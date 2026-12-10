"""GitHub-hosted half of backend CD. No production credentials reach Actions."""

import json
import os
import subprocess
import time


def api(path, body=None):
    command = ["gh", "api", path]
    if body is not None:
        command += ["--method", "POST", "--input", "-"]
    result = subprocess.run(command, input=json.dumps(body) if body is not None else None,
                            text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    sha = os.environ["DEPLOY_SHA"]
    deployment = api(f"repos/{repository}/deployments", {
        "ref": sha, "task": "backend-cd", "environment": "backend-production",
        "auto_merge": False, "required_contexts": [], "production_environment": True,
        "description": "Backend deployment after successful push CI",
        "payload": {"ci_run_id": int(os.environ["CI_RUN_ID"]),
                    "actions_run_id": int(os.environ["GITHUB_RUN_ID"])},
    })
    deployment_id = deployment["id"]
    print(f"Deployment {deployment_id} requested for {sha}.", flush=True)
    deadline = time.monotonic() + 35 * 60
    previous = None
    while time.monotonic() < deadline:
        statuses = api(f"repos/{repository}/deployments/{deployment_id}/statuses?per_page=1")
        status = statuses[0] if statuses else {"state": "pending", "description": "Waiting for deployment agent"}
        message = f'{status["state"]}: {status.get("description", "")}'
        if message != previous:
            print(message, flush=True)
            previous = message
        if status["state"] in ("success", "inactive"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
                summary.write(f'Backend `{sha}`: {status.get("description", status["state"])}\n')
            return
        if status["state"] in ("error", "failure"):
            raise SystemExit("Backend deployment failed; see deployment status and private host logs.")
        time.sleep(10)
    raise SystemExit("Deployment agent did not finish within 35 minutes. Check host service before retrying.")


if __name__ == "__main__":
    main()
