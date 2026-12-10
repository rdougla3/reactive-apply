"""Outbound-only host agent for CI-gated GitHub backend deployment requests."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time

from backend import Deployment, atomic_json


def api(repository, path, body=None):
    command = ["gh", "api", f"repos/{repository}/{path}"]
    if body is not None:
        command += ["--method", "POST", "--input", "-"]
    result = subprocess.run(command, input=json.dumps(body) if body is not None else None,
                            text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def validate(deployment, run, repository, branch, head):
    return (deployment.get("task") == "backend-cd"
            and deployment.get("environment") == "backend-production"
            and deployment.get("creator", {}).get("login") == "github-actions[bot]"
            and run.get("path") == ".github/workflows/ci.yml"
            and run.get("event") == "push" and run.get("conclusion") == "success"
            and run.get("status") == "completed" and run.get("head_branch") == branch
            and run.get("head_repository", {}).get("full_name") == repository
            and run.get("head_sha") == deployment.get("sha") == head)


def status(config, deployment_id, state, description):
    api(config["repository"], f"deployments/{deployment_id}/statuses", {
        "state": state, "description": description[:140], "auto_inactive": False,
    })


def process(config, config_path):
    controller = Deployment(config)
    with (controller.directory / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        controller.recover()
        controller.recover_health()
    repository = config["repository"]
    completed_path = controller.directory / "completed-requests.json"
    completed = json.loads(completed_path.read_text()) if completed_path.exists() else []
    def finish(deployment_id):
        completed.append(deployment_id)
        atomic_json(completed_path, completed[-1000:])
    deployments = api(repository, "deployments?environment=backend-production&task=backend-cd&per_page=100")
    for deployment in reversed(deployments):
        deployment_id = deployment["id"]
        if deployment_id in completed:
            continue
        statuses = api(repository, f"deployments/{deployment_id}/statuses?per_page=1")
        if statuses and statuses[0]["state"] in ("success", "failure", "error", "inactive"):
            finish(deployment_id)
            continue
        payload = deployment.get("payload") or {}
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except ValueError:
                payload = {}
        if not isinstance(payload, dict):
            payload = {}
        ci_run_id = payload.get("ci_run_id")
        if type(ci_run_id) is not int or ci_run_id < 1:
            status(config, deployment_id, "error", "Rejected: missing CI run ID")
            finish(deployment_id)
            continue
        run = api(repository, f"actions/runs/{ci_run_id}")
        branch = config.get("branch", "main")
        head = api(repository, f"git/ref/heads/{branch}")["object"]["sha"]
        if not validate(deployment, run, repository, branch, head):
            status(config, deployment_id, "inactive", "Not deployed: request is untrusted, CI failed, or commit was superseded")
            finish(deployment_id)
            continue
        status(config, deployment_id, "in_progress", "Building and checking backend; current release remains online during build")
        directory = Path(config["directory"])
        work = Path(tempfile.mkdtemp(prefix="source-", dir=directory))
        log_path = directory / f"deployment-{deployment_id}.log"
        try:
            # Fresh source, exact verified SHA. No artifacts or scripts supplied by pull-request CI.
            with log_path.open("wb") as log:
                commands = [
                    ["git", "init", "--quiet", str(work)],
                    ["git", "-C", str(work), "fetch", "--quiet", "--depth=1", config["source_url"], deployment["sha"]],
                    ["git", "-C", str(work), "checkout", "--quiet", "--detach", "FETCH_HEAD"],
                    ["python3", str(Path(__file__).with_name("backend.py")), "--config", str(config_path),
                     "--source", str(work), "--revision", deployment["sha"]],
                ]
                for command in commands:
                    subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, check=True)
            message = log_path.read_text().strip().splitlines()[-1]
            # Controller emits one public-safe outcome. Build, SQL and application logs stay private.
            if not message.startswith(("Skipped:", "Deployed ", "Superseded:")):
                raise RuntimeError("Deployment controller returned no result")
            status(config, deployment_id, "inactive" if message.startswith("Superseded:") else "success", message)
        except Exception:
            status(config, deployment_id, "failure", "Deployment failed; rollback attempted. Inspect private host deployment log")
        finally:
            shutil.rmtree(work)
        finish(deployment_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    config = json.loads(args.config.read_text())
    directory = Path(config["directory"])
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / "agent.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stopping = False
        def stop(signum, frame):
            nonlocal stopping
            stopping = True
        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGINT, stop)
        while not stopping:
            try:
                process(config, args.config.resolve())
            except Exception as error:
                # Never write API output or command arguments (potential private payloads) to the journal.
                print(f"Deployment poll failed ({type(error).__name__}); retrying.", flush=True)
            if args.once:
                break
            time.sleep(15)


if __name__ == "__main__":
    main()
