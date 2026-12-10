"""Install host controller and adopt an existing backend behind the stable router.

Run on the Docker host with a PRIVATE config, the current backend name, and its source checkout.
The current image is reused; no database migration or source build is introduced during adoption.
"""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

from backend import Deployment, atomic_json, fingerprints, router_config


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--current-container", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    config = json.loads(args.config.read_text())
    controller = Deployment(config)
    directory = controller.directory
    if controller.state_path.exists():
        parser.error("Already initialized. Update installed scripts separately; do not repeat adoption.")
    current = controller.inspect(args.current_container)
    image = current["Image"]
    environment = dict(entry.split("=", 1) for entry in current["Config"]["Env"])
    revision = environment.get("APP_REVISION")
    if not revision:
        parser.error("Current image must identify its source with APP_REVISION")
    # Pull before changing any live traffic. Failure leaves the existing service untouched.
    controller.docker("pull", "nginx:1.28-alpine")
    bootstrap = config["container_prefix"] + "-initial"
    controller.start(bootstrap, image)
    try:
        controller.direct_health(bootstrap, revision)
    except BaseException:
        controller.remove(bootstrap)
        raise
    router_directory = directory / "router"
    router_directory.mkdir(mode=0o755, exist_ok=True)
    router_directory.chmod(0o755)
    router_file = router_directory / "nginx.conf"
    router_file.write_text(router_config(bootstrap))
    router_file.chmod(0o644)
    code = directory / "code"
    code.mkdir(mode=0o700, exist_ok=True)
    for filename in ("backend.py", "backend_agent.py"):
        shutil.copyfile(Path(__file__).with_name(filename), code / filename)
    installed_config = directory / "config.json"
    atomic_json(installed_config, config)
    atomic_json(directory / "adoption-backup.json", {
        "original_container": args.current_container, "image": image, "revision": revision,
    })
    # Current container remains available for immediate manual recovery throughout installation.
    # Caller replaces its Compose service with the router only AFTER this preparation succeeds.
    atomic_json(controller.state_path, {**fingerprints(args.source, revision), "revision": revision,
                                        "image": image, "container": bootstrap})
    unit_directory = Path.home() / ".config/systemd/user"
    unit_directory.mkdir(parents=True, exist_ok=True)
    unit = f"""[Unit]
Description=Reactive Apply CI-gated backend deployment agent

[Service]
ExecStart=/usr/bin/python3 {code}/backend_agent.py --config {installed_config}
WorkingDirectory={directory}
Environment=PATH={Path.home()}/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=PYTHONDONTWRITEBYTECODE=1
UMask=0077
Restart=on-failure
RestartSec=15
KillMode=mixed
TimeoutStopSec=1800

[Install]
WantedBy=default.target
"""
    (unit_directory / "reactive-apply-backend-cd.service").write_text(unit)
    subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
    print("Prepared healthy backend and host service. Replace the Compose backend with the router, verify health,")
    print("then enable --now reactive-apply-backend-cd.service. Preserve the stopped original container for rollback.")


if __name__ == "__main__":
    main()
