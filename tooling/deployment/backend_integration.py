"""Exercise real Docker, proxy and PostgreSQL rollback on a disposable installation.

Usage: python3 tooling/deployment/backend_integration.py --image LOCAL_BUILT_BACKEND_IMAGE
Never points at production services, creates application users, or sends email.
"""

import argparse
import http.client
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import uuid

from backend import Deployment, atomic_json, fingerprints, router_config


def command(*args, **kwargs):
    return subprocess.check_output(args, stderr=subprocess.PIPE, **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    prefix = "backend-cd-test-" + uuid.uuid4().hex[:10]
    network, volume = prefix + "-net", prefix + "-data"
    postgres, old, router = prefix + "-pg", prefix + "-old", prefix + "-router"
    command("docker", "network", "create", network)
    command("docker", "volume", "create", volume)
    try:
        with tempfile.TemporaryDirectory(prefix=prefix) as temporary:
            directory = Path(temporary)
            state = directory / "state"
            state.mkdir()
            source = directory / "source"
            source.mkdir()
            command("git", "init", "-q", "-b", "main", str(source))
            command("git", "-C", str(source), "config", "user.name", "Fixture")
            command("git", "-C", str(source), "config", "user.email", "fixture@example.test")
            env_file = directory / "server.env"
            env_file.write_text(f"""DATABASE_URL=postgresql://fixture:fixture@{postgres}:5432/fixture
APP_URL=http://localhost:3000
AUTH_SECRET=isolated-deployment-test-secret-32-characters
ENCRYPTION_SECRET=isolated-deployment-test-encryption-32-characters
STORAGE_BACKEND=local
LOCAL_STORAGE_PATH=/app/data
FLAG_DISABLE_SIGNUPS=true
""")
            command("docker", "run", "-d", "--name", postgres, "--network", network,
                    "-e", "POSTGRES_USER=fixture", "-e", "POSTGRES_PASSWORD=fixture", "-e", "POSTGRES_DB=fixture",
                    "--tmpfs", "/var/lib/postgresql/data:rw,size=256m", "postgres:17-alpine")
            deadline = time.monotonic() + 60
            while subprocess.run(["docker", "exec", postgres, "pg_isready", "-U", "fixture"],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
                if time.monotonic() > deadline:
                    raise RuntimeError("Disposable PostgreSQL did not start")
                time.sleep(1)
            command("docker", "run", "--rm", "--user", "0", "--entrypoint", "sh",
                    "-v", f"{volume}:/app/data", args.image, "-c", "chown 1000:1000 /app/data")
            config = {"directory": str(state), "image_repository": "local/" + prefix,
                      "container_prefix": prefix, "network": network, "data_volume": volume,
                      "postgres": postgres, "daemon": prefix + "-daemon", "router": router,
                      "env_file": str(env_file), "source_url": str(source), "health_timeout": 20,
                      "drain_seconds": 0}
            controller = Deployment(config)
            controller.start(old, args.image)
            environment = controller.inspect(old)["Config"]["Env"]
            revision = next(value.split("=", 1)[1] for value in environment if value.startswith("APP_REVISION="))
            controller.direct_health(old, revision)
            # Fixture stand-in writer: verifies the same stop/resume path as the production mail daemon.
            command("docker", "run", "-d", "--name", config["daemon"], "--network", network,
                    "--entrypoint", "node", args.image, "-e",
                    "process.on('SIGTERM',()=>process.exit()); setInterval(()=>{},1000)")
            router_directory = state / "router"
            router_directory.mkdir(mode=0o755)
            router_directory.chmod(0o755)
            router_file = router_directory / "nginx.conf"
            router_file.write_text(router_config(old))
            router_file.chmod(0o644)
            command("docker", "run", "-d", "--name", router, "--network", network,
                    "--user", "101:101", "--read-only", "--tmpfs", "/tmp:rw,size=16m",
                    "--cap-drop", "ALL", "--entrypoint", "nginx", "-p", "127.0.0.1::3000",
                    "-v", f"{router_directory}:/etc/nginx:ro", "nginx:1.28-alpine", "-g", "daemon off;")
            port = controller.inspect(router)["NetworkSettings"]["Ports"]["3000/tcp"][0]["HostPort"]
            config["health_url"] = f"http://127.0.0.1:{port}/api/health"
            config["public_health_url"] = config["health_url"]
            controller.health(config["health_url"], revision)
            connection = http.client.HTTPConnection("127.0.0.1", int(port), timeout=5)
            connection.request("GET", "/api/health", headers={"Cookie": "fixture=" + "x" * 10_000})
            assert connection.getresponse().status == 200
            connection.close()
            # Headers only: compare direct/proxied handling without uploading 150 MiB or touching user data.
            def large_request_headers(target_port):
                connection = http.client.HTTPConnection("127.0.0.1", int(target_port), timeout=5)
                connection.putrequest("OPTIONS", "/api/rpc")
                connection.putheader("Origin", "http://localhost:3000")
                connection.putheader("Access-Control-Request-Method", "POST")
                connection.putheader("Content-Length", str(150 * 1024 * 1024))
                connection.endheaders()
                response_status = connection.getresponse().status
                connection.close()
                return response_status
            direct_port = controller.inspect(old)["NetworkSettings"]["Ports"]["3000/tcp"][0]["HostPort"]
            expected = large_request_headers(direct_port)
            assert expected != 413
            assert large_request_headers(port) == expected
            print("PASS: proxy preserves large cookie headers and backend request-body limits", flush=True)
            def sql(query):
                return command("docker", "exec", postgres, "psql", "-U", "fixture", "-d", "fixture",
                               "-At", "-v", "ON_ERROR_STOP=1", "-c", query).decode().strip()
            sql("CREATE TABLE deployment_fixture (value text); INSERT INTO deployment_fixture VALUES ('baseline');")
            command("docker", "exec", old, "node", "-e",
                    "require('node:fs').writeFileSync('/app/data/deployment-fixture.txt','baseline')")
            script = """import { createRequire } from 'node:module';
const require = createRequire('/app/apps/server/package.json');
const { Client } = require('pg');
if (process.env.DEPLOY_TEST_MODE !== 'healthy') {
  require('node:fs').writeFileSync('/app/data/deployment-fixture.txt','candidate');
  const client = new Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  await client.query('ALTER TABLE deployment_fixture ADD COLUMN IF NOT EXISTS candidate_only text');
  await client.query(\"INSERT INTO deployment_fixture VALUES ('candidate', 'changed')\");
  await client.end();
  if (process.env.DEPLOY_TEST_MODE === 'db-fail') process.exit(1);
}
await (await import('/app/apps/server/dist/index.mjs')).main();
"""
            (source / "simulate.mjs").write_text(script)
            def commit(mode):
                (source / "Dockerfile").write_text(f"""FROM {args.image}
ARG APP_REVISION
ENV APP_REVISION=$APP_REVISION DEPLOY_TEST_MODE={mode}
COPY --chown=node:node simulate.mjs /app/simulate.mjs
CMD ["node", "/app/simulate.mjs"]
""")
                command("git", "-C", str(source), "add", ".")
                command("git", "-C", str(source), "commit", "-qm", mode)
                return command("git", "-C", str(source), "rev-parse", "HEAD").decode().strip()
            initial = commit("initial")
            inputs = fingerprints(source, initial)
            atomic_json(controller.state_path, {**inputs, "container": old, "revision": revision, "image": args.image})

            assert controller.deploy(source, initial, inputs).startswith("Skipped:")
            print("PASS: unchanged inputs skip image build/replacement", flush=True)
            parallel = commit("healthy")
            controller.deploy(source, parallel, fingerprints(source, parallel))
            assert not controller.exists(old)
            controller.health(config["health_url"], parallel)
            print("PASS: real image starts alongside old, proxy switches, previous container drains and is removed", flush=True)

            failed = commit("db-fail")
            db_inputs = {**fingerprints(source, failed), "database_fingerprint": "failed-migration-fixture"}
            try:
                controller.deploy(source, failed, db_inputs)
            except RuntimeError:
                pass
            else:
                raise AssertionError("Broken candidate was accepted")
            assert sql("SELECT string_agg(value, ',') FROM deployment_fixture") == "baseline"
            assert sql("SELECT count(*) FROM information_schema.columns WHERE table_name='deployment_fixture' "
                       "AND column_name='candidate_only'") == "0"
            assert command("docker", "exec", controller.state()["container"], "cat",
                           "/app/data/deployment-fixture.txt").decode() == "baseline"
            controller.health(config["health_url"], parallel)
            assert controller.running(config["daemon"])
            print("PASS: failed schema/data mutation restored from pg_dump, old image healthy, writer resumed", flush=True)

            previous_parallel = controller.state()["container"]
            success = commit("db-good")
            db_inputs = {**fingerprints(source, success), "database_fingerprint": "successful-migration-fixture"}
            controller.deploy(source, success, db_inputs)
            assert not controller.exists(previous_parallel)
            assert sql("SELECT string_agg(value, ',' ORDER BY value) FROM deployment_fixture") == "baseline,candidate"
            controller.health(config["health_url"], success)
            assert controller.running(config["daemon"])
            print("PASS: database release opens traffic only after readiness, schema/data retained", flush=True)
    finally:
        containers = command("docker", "ps", "-aq", "--filter", f"network={network}").decode().split()
        if containers:
            command("docker", "rm", "-f", *containers)
        command("docker", "network", "rm", network)
        command("docker", "volume", "rm", volume)
        images = command("docker", "image", "ls", "--format", "{{.Repository}}:{{.Tag}}", "local/" + prefix).decode().split()
        if images:
            command("docker", "image", "rm", *images)


if __name__ == "__main__":
    main()
