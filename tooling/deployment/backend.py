"""Local Docker rollout controller. Configuration, state and backups stay on the host."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tarfile
import time
import urllib.error
import urllib.request


class Superseded(RuntimeError):
    pass


def atomic_json(path, value):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w") as stream:
        stream.write(json.dumps(value, indent=2) + "\n")
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def image_input(path):
    # The image includes web assets/SSR, shared packages, capture helper and build tooling.
    # Unknown paths deliberately rebuild. Keep this list in sync with Dockerfile COPY/build inputs.
    if path == "apps/mobile/package.json":
        return True
    if path.startswith((".agents/", ".github/", ".vscode/", "docs/", "tests/", "services/",
                        "apps/mobile/", "tooling/deployment/", "tooling/searxng/")):
        return False
    if path in ("AGENTS.md", "CLAUDE.md", "CODING_STANDARDS.md", "README.md", "NOTICE.md",
                "GLOSSARY.md", "SECURITY.md", "LICENSE") or path.startswith("compose."):
        return False
    if re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", path):
        return False
    return True


def database_input(path):
    return image_input(path) and (path.startswith(("migrations/", "packages/db/")) or path in (
        "apps/server/src/startup/checks.ts", "apps/server/src/startup/schema-check.ts"))


def daemon_input(path):
    return (path.startswith("services/daemon/")
            and not path.startswith("services/daemon/tests/")
            and not path.endswith(".pyc"))


def fingerprints(repository, revision):
    tree = subprocess.check_output(["git", "ls-tree", "-r", "-z", revision], cwd=repository)
    image, database, daemon = hashlib.sha256(), hashlib.sha256(), hashlib.sha256()
    for entry in tree.split(b"\0"):
        if not entry:
            continue
        path = entry.split(b"\t", 1)[1].decode()
        if image_input(path):
            image.update(entry + b"\0")
        if database_input(path):
            database.update(entry + b"\0")
        if daemon_input(path):
            daemon.update(entry + b"\0")
    return {
        "image_fingerprint": image.hexdigest(),
        "database_fingerprint": database.hexdigest(),
        "daemon_fingerprint": daemon.hexdigest(),
    }


def router_config(backend, maintenance=False):
    if backend is not None and not re.fullmatch(r"[a-zA-Z0-9_.-]+", backend):
        raise ValueError("Invalid backend container name")
    location = "return 503;" if backend is None else f"""
        proxy_pass http://{backend}:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_buffer_size 32k;
        proxy_buffers 8 16k;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        # The backend enforces route-specific body limits (including 160 MiB RPC batches).
        client_max_body_size 0;
    """
    locations = f"location / {{ {location} }}"
    if backend is not None and maintenance:
        locations = (f"location = /api/health {{ {location} }} "
                     'location / { add_header Retry-After "15" always; return 503; }')
    return """worker_processes 1;
pid /tmp/nginx.pid;
error_log /dev/stderr warn;
worker_shutdown_timeout 120s;
events { worker_connections 1024; }
http {
    access_log off;
    client_body_temp_path /tmp/client_temp;
    proxy_temp_path /tmp/proxy_temp;
    fastcgi_temp_path /tmp/fastcgi_temp;
    uwsgi_temp_path /tmp/uwsgi_temp;
    scgi_temp_path /tmp/scgi_temp;
    large_client_header_buffers 4 16k;
    map $http_upgrade $connection_upgrade { default upgrade; '' ''; }
    server {
        listen 3000;
        LOCATIONS
    }
}
""".replace("LOCATIONS", locations)


class Deployment:
    def __init__(self, config):
        self.config = config
        self.directory = Path(config["directory"])
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.state_path = self.directory / "state.json"
        self.journal_path = self.directory / "transaction.json"

    def docker(self, *arguments, **kwargs):
        # Docker/Node diagnostics may contain private data: never stream them into Actions logs.
        result = subprocess.run(["docker", *arguments], capture_output=True, **kwargs)
        if result.returncode:
            with (self.directory / "last-error.log").open("wb") as log:
                log.write(result.stdout or b"")
                log.write(result.stderr or b"")
            raise RuntimeError(f"Docker {arguments[0]} failed; diagnostics saved privately")
        return result.stdout

    def state(self):
        return json.loads(self.state_path.read_text())

    def journal(self, transaction):
        atomic_json(self.journal_path, transaction)

    def inspect(self, name):
        return json.loads(self.docker("inspect", name))[0]

    def exists(self, name):
        return subprocess.run(["docker", "inspect", name], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL).returncode == 0

    def running(self, name):
        return self.inspect(name)["State"]["Running"]

    def daemon_mount_dir(self):
        if self.config.get("daemon_source_dir"):
            return Path(self.config["daemon_source_dir"])
        daemon_name = self.config.get("daemon")
        if not daemon_name:
            return None
        mounts = self.inspect(daemon_name).get("Mounts") or []
        for mount in mounts:
            if mount.get("Type") == "bind" and mount.get("Destination") == "/opt/applicant-daemon" and mount.get("Source"):
                return Path(mount["Source"])
        return None

    def sync_daemon(self, source, restart=True):
        src_dir = Path(source) / "services" / "daemon"
        dst_dir = self.daemon_mount_dir()
        if dst_dir is None or not dst_dir.is_dir() or not (dst_dir / "daemon.py").is_file() or not (src_dir / "daemon.py").is_file():
            raise RuntimeError("Daemon mount directory not found or invalid")
        for entry in sorted(src_dir.iterdir()):
            if not entry.is_file() or entry.suffix not in (".py", ".sh"):
                continue
            target = dst_dir / entry.name
            temporary = target.with_suffix(target.suffix + ".tmp")
            data = entry.read_bytes()
            with temporary.open("wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.chmod(0o755 if entry.suffix == ".sh" else 0o644)
            temporary.replace(target)
        daemon_name = self.config.get("daemon")
        if restart and daemon_name and self.running(daemon_name):
            self.docker("restart", "--time", "30", daemon_name)

    def health(self, url, revision, timeout=None):
        deadline = time.monotonic() + (timeout or self.config.get("health_timeout", 180))
        consecutive = 0
        while time.monotonic() < deadline:
            try:
                request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 Backend-CD",
                                                              "Cache-Control": "no-cache"})
                with urllib.request.urlopen(request, timeout=5) as response:
                    body = json.load(response)
                    valid = (response.status == 200 and body.get("status") == "healthy"
                             and body.get("revision") == revision
                             and body.get("database", {}).get("status") == "healthy"
                             and body.get("storage", {}).get("status") == "healthy")
                consecutive = consecutive + 1 if valid else 0
                if consecutive >= 3:
                    return body
            except (OSError, ValueError, urllib.error.HTTPError):
                consecutive = 0
            time.sleep(1)
        raise RuntimeError("Health checks failed or returned the wrong revision")

    def direct_health(self, name, revision):
        ports = self.inspect(name)["NetworkSettings"]["Ports"]["3000/tcp"]
        self.health(f'http://127.0.0.1:{ports[0]["HostPort"]}/api/health', revision)

    def route(self, backend, maintenance=False):
        path = self.directory / "router" / "nginx.conf"
        previous = path.read_text()
        temporary = path.with_suffix(".tmp")
        temporary.write_text(router_config(backend, maintenance))
        temporary.chmod(0o644)
        temporary.replace(path)
        try:
            self.docker("exec", self.config["router"], "nginx", "-t")
            self.docker("exec", self.config["router"], "nginx", "-s", "reload")
        except BaseException:
            path.write_text(previous)
            self.docker("exec", self.config["router"], "nginx", "-s", "reload")
            raise

    def start(self, name, image):
        self.docker("run", "-d", "--name", name, "--restart", "unless-stopped",
                    "--network", self.config["network"], "--user", "1000:1000",
                    "--env-file", self.config["env_file"], "-e", "STRICT_SCHEMA_CHECK=true",
                    "-p", "127.0.0.1::3000", "--mount",
                    f'type=volume,src={self.config["data_volume"]},dst=/app/data',
                    "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m", "--cap-drop", "ALL",
                    "--security-opt", "no-new-privileges:true", "--memory", "768m",
                    "--pids-limit", "128", "--log-driver", "local", "--log-opt", "max-size=5m",
                    "--log-opt", "max-file=3", "--label", "reactive-apply.backend-cd=true", image)

    def stop(self, name):
        self.docker("stop", "--time", "120", name)

    def remove(self, name):
        # Save recent diagnostics before removing a failed candidate container.
        with (self.directory / f"candidate-{name}.log").open("wb") as log:
            subprocess.run(["docker", "logs", "--tail", "200", name], stdout=log, stderr=subprocess.STDOUT)
        self.docker("rm", "-f", name)

    def backup(self, path):
        container = self.config["postgres"]
        command = 'exec pg_dump --format=custom --create --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"'
        with path.open("wb") as backup:
            result = subprocess.run(["docker", "exec", container, "sh", "-ceu", command],
                                    stdout=backup, stderr=subprocess.PIPE)
            backup.flush()
            os.fsync(backup.fileno())
        if result.returncode or not path.stat().st_size:
            raise RuntimeError("Database backup failed; replacement was not started")
        with path.open("rb") as backup:
            self.docker("exec", "-i", container, "pg_restore", "--list", stdin=backup)

    def restore(self, path):
        container = self.config["postgres"]
        # Writes remain blocked until both the database and previous server pass readiness.
        command = ('exec pg_restore --username="$POSTGRES_USER" --dbname=postgres '
                   '--clean --if-exists --create --exit-on-error')
        with path.open("rb") as backup:
            self.docker("exec", "-i", container, "sh", "-ceu", command, stdin=backup)

    def backup_data(self, path, image):
        # Startup cleanup can touch local uploads. Rollback must restore files as well as their database rows.
        mount = f'type=volume,src={self.config["data_volume"]},dst=/app/data,readonly'
        with path.open("wb") as backup:
            result = subprocess.run(["docker", "run", "--rm", "--network", "none", "--user", "1000:1000",
                                     "--read-only", "--mount", mount, "--entrypoint", "tar", image,
                                     "-czf", "-", "-C", "/app/data", "."], stdout=backup, stderr=subprocess.PIPE)
            backup.flush()
            os.fsync(backup.fileno())
        if result.returncode:
            raise RuntimeError("Local data backup failed; replacement was not started")
        with tarfile.open(path, "r:gz") as archive:
            archive.getmembers()

    def restore_data(self, path, image):
        mount = f'type=volume,src={self.config["data_volume"]},dst=/app/data'
        self.docker("run", "--rm", "--network", "none", "--user", "1000:1000", "--read-only",
                    "--mount", mount, "--entrypoint", "node", image, "-e",
                    "const fs=require('node:fs'); for(const p of fs.readdirSync('/app/data')) "
                    "fs.rmSync('/app/data/'+p,{recursive:true,force:true});")
        with path.open("rb") as backup:
            self.docker("run", "--rm", "-i", "--network", "none", "--user", "1000:1000", "--read-only",
                        "--mount", mount, "--entrypoint", "tar", image,
                        "-xzf", "-", "-C", "/app/data", "--no-same-owner", stdin=backup)

    def verify_head(self, revision):
        current = subprocess.check_output(["git", "ls-remote", self.config["source_url"],
                                           f'refs/heads/{self.config.get("branch", "main")}'], text=True)
        if current.split()[0] != revision:
            raise Superseded("Main advanced; refusing to deploy a superseded commit")

    def cleanup(self, transaction):
        # A crash after committing but before opening traffic must finish activation, never restore data.
        self.direct_health(transaction["candidate"], self.state()["revision"])
        self.route(transaction["candidate"])
        old = transaction["previous"]["container"]
        if old != transaction["candidate"] and self.exists(old):
            if self.running(old):
                # Reload drains old proxy workers; stop then drains HTTP and scheduler work in Node.
                time.sleep(self.config.get("drain_seconds", 5))
                self.stop(old)
            self.docker("rm", "-f", old)
        if transaction.get("daemon_was_running"):
            self.docker("start", self.config["daemon"])
        self.journal_path.unlink()

    def rollback(self, transaction):
        old = transaction["previous"]
        candidate = transaction["candidate"]
        if transaction.get("rollback_committed"):
            # Traffic may already have reopened. Retrying recovery must never restore an older snapshot again.
            self.docker("start", old["container"])
            self.direct_health(old["container"], old["revision"])
            self.route(old["container"])
            if transaction.get("daemon_was_running"):
                self.docker("start", self.config["daemon"])
            self.journal_path.unlink()
            return
        if transaction["database"]:
            self.route(None)
            # Candidate may have crashed or never started. Use an existence check, not a forced assumption.
            if self.exists(candidate):
                self.remove(candidate)
            if transaction.get("backup_ready") and transaction.get("candidate_started"):
                self.restore(Path(transaction["backup"]))
                self.restore_data(Path(transaction["backup"] + ".data.tar.gz"), old["image"])
            self.docker("start", old["container"])
            self.direct_health(old["container"], old["revision"])
            self.route(old["container"], maintenance=True)
        else:
            self.docker("start", old["container"])
            self.route(old["container"])
            if self.exists(candidate):
                self.remove(candidate)
        self.health(self.config["health_url"], old["revision"])
        if transaction["database"] and self.config.get("public_health_url"):
            self.health(self.config["public_health_url"], old["revision"])
        atomic_json(self.state_path, old)
        if transaction["database"]:
            transaction["rollback_committed"] = True
            self.journal(transaction)
            self.route(old["container"])
        if transaction.get("daemon_was_running"):
            self.docker("start", self.config["daemon"])
        self.journal_path.unlink()

    def recover(self):
        if self.journal_path.exists():
            transaction = json.loads(self.journal_path.read_text())
            if transaction.get("committed"):
                self.cleanup(transaction)
            else:
                self.rollback(transaction)

    def recover_health(self):
        # The existing Compose watchdog now sees the proxy. Keep equivalent recovery for its managed backend.
        if self.journal_path.exists():
            return
        container = self.inspect(self.state()["container"])
        current = container["State"]
        path = self.directory / "health-recovery.json"
        history = json.loads(path.read_text()) if path.exists() else {}
        now = time.time()
        attempts = [stamp for stamp in history.get("attempts", []) if now - stamp < 3600]
        identity = container["Id"] + current["StartedAt"]
        unhealthy = (current.get("Running") and not current.get("Restarting") and not current.get("Paused")
                     and current.get("Health", {}).get("Status") == "unhealthy")
        since = history.get("since") if history.get("identity") == identity else None
        since = (since or now) if unhealthy else None
        record = {"identity": identity, "since": since, "attempts": attempts}
        if unhealthy and now - since >= 120 and len(attempts) < 3 and (not attempts or now - attempts[-1] >= 600):
            # Reserve cooldown before restarting, including if Docker fails or the agent is interrupted.
            record["attempts"].append(now)
            atomic_json(path, record)
            self.docker("restart", "--time", "120", self.state()["container"])
        else:
            atomic_json(path, record)

    def deploy(self, source, revision, inputs):
        self.recover()
        old = self.state()
        image_changed = inputs["image_fingerprint"] != old.get("image_fingerprint")
        daemon_changed = bool(inputs.get("daemon_fingerprint")) and inputs.get("daemon_fingerprint") != old.get("daemon_fingerprint")
        if not image_changed and not daemon_changed:
            self.health(self.config["health_url"], old["revision"])
            return "Skipped: Docker image and daemon inputs unchanged; existing backend healthy"
        if not image_changed and daemon_changed:
            self.verify_head(revision)
            self.health(self.config["health_url"], old["revision"])
            self.sync_daemon(source, restart=True)
            atomic_json(self.state_path, {**old, "daemon_fingerprint": inputs["daemon_fingerprint"],
                                          "daemon_revision": revision, "deployed_at": time.time()})
            return "Deployed daemon update"
        image = f'{self.config["image_repository"]}:{revision}'
        # No traffic or writer changes until the complete image has built.
        build_log = self.directory / "build.log"
        with build_log.open("wb") as log:
            result = subprocess.run(["docker", "build", "--build-arg", f"APP_REVISION={revision}",
                                     "--tag", image, str(source)], stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            raise RuntimeError("Image build failed; current backend was left running")
        self.verify_head(revision)
        readiness = self.health(self.config["health_url"], old["revision"])
        transaction = {"previous": old, "candidate": f'{self.config["container_prefix"]}-{revision[:12]}',
                       "database": inputs["database_fingerprint"] != old.get("database_fingerprint"),
                       "backup": str(self.directory / "backups" / f"{time.time_ns()}.dump")}
        if transaction["database"] and readiness.get("storage", {}).get("type") != "local":
            raise RuntimeError("Database deployment requires a supported storage recovery plan; current backend left running")
        # A stopped previous release may share the SHA on retries. Never overwrite the active container.
        if transaction["candidate"] == old["container"]:
            transaction["candidate"] += f"-{time.time_ns()}"
        self.journal(transaction)
        try:
            if transaction["database"]:
                transaction["daemon_was_running"] = self.running(self.config["daemon"])
                self.journal(transaction)
                self.route(None)
                if transaction["daemon_was_running"]:
                    self.stop(self.config["daemon"])
                self.stop(old["container"])
                backup = Path(transaction["backup"])
                backup.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                self.backup(backup)
                self.backup_data(Path(str(backup) + ".data.tar.gz"), old["image"])
                transaction["backup_ready"] = True
                self.journal(transaction)
            # Persist intent before docker run: a failed run can still have applied migrations.
            transaction["candidate_started"] = True
            self.journal(transaction)
            self.start(transaction["candidate"], image)
            self.direct_health(transaction["candidate"], revision)
            self.verify_head(revision)
            # Database releases stay read-only to visitors until all readiness checks pass.
            self.route(transaction["candidate"], maintenance=transaction["database"])
            self.health(self.config["health_url"], revision)
            if self.config.get("public_health_url"):
                self.health(self.config["public_health_url"], revision)
            new = {**inputs, "revision": revision, "image": image, "container": transaction["candidate"],
                   "previous_container": old["container"], "deployed_at": time.time()}
            if daemon_changed:
                if "daemon_fingerprint" in old:
                    new["daemon_fingerprint"] = old["daemon_fingerprint"]
                else:
                    new.pop("daemon_fingerprint", None)
            atomic_json(self.state_path, new)
            transaction["committed"] = True
            self.journal(transaction)
        except BaseException:
            if not transaction.get("committed"):
                self.rollback(transaction)
            raise
        self.cleanup(transaction)
        if daemon_changed:
            self.sync_daemon(source, restart=True)
            new["daemon_fingerprint"] = inputs["daemon_fingerprint"]
            new["daemon_revision"] = revision
            atomic_json(self.state_path, new)
            return ("Deployed with database backup and daemon update" if transaction["database"]
                    else "Deployed alongside previous backend with daemon update")
        return "Deployed with database backup" if transaction["database"] else "Deployed alongside previous backend"


def interrupt(signum, frame):
    # A second stop request must not interrupt database recovery halfway through.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    raise InterruptedError("Deployment interrupted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        parser.error("A full commit SHA is required")
    os.umask(0o077)
    deployment = Deployment(json.loads(args.config.read_text()))
    with (deployment.directory / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, interrupt)
        try:
            outcome = deployment.deploy(args.source, args.revision, fingerprints(args.source, args.revision))
        except Superseded:
            outcome = "Superseded: newer main commit awaits successful CI"
        print(outcome, flush=True)


if __name__ == "__main__":
    main()
