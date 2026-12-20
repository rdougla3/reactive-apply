"""Rollout ordering, trust boundaries and crash/failed-migration recovery."""

import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from backend import Deployment, atomic_json, daemon_input, database_input, fingerprints, image_input, router_config
from backend_agent import automerge_pull_requests, owner_authorized, validate


class InputsTests(unittest.TestCase):
    def test_runtime_inputs_include_frontend_and_dependencies_but_not_docs_or_mobile(self):
        for path in ("apps/server/src/index.ts", "apps/web/src/index.tsx", "apps/web/locales/en-US.po",
                     "packages/ai/src/prompts/agent.md", "tooling/capture/build.mjs", "tooling/locales/generate.ts",
                     "Dockerfile", ".dockerignore", "pnpm-lock.yaml", "apps/mobile/package.json"):
            self.assertTrue(image_input(path), path)
        for path in ("docs/guide.mdx", ".github/workflows/ci.yml", "README.md", "apps/mobile/app/index.tsx",
                     "services/daemon/daemon.py", "tooling/deployment/backend.py", "tooling/searxng/settings.yml",
                     "packages/api/src/foo.test.ts"):
            self.assertFalse(image_input(path), path)
        self.assertTrue(database_input("migrations/new/migration.sql"))
        self.assertTrue(database_input("packages/db/src/schema/applicant.ts"))
        self.assertTrue(database_input("apps/server/src/startup/checks.ts"))
        self.assertFalse(database_input("packages/db/src/migrations.integration.test.ts"))
        self.assertFalse(database_input("apps/server/src/http/health.ts"))
        self.assertTrue(daemon_input("services/daemon/mail_sync.py"))
        self.assertTrue(daemon_input("services/daemon/daemon.py"))
        self.assertFalse(daemon_input("services/daemon/tests/test_daemon.py"))
        self.assertFalse(daemon_input("apps/server/src/index.ts"))

    def test_fingerprints_detect_removals_and_do_not_depend_on_commit_message(self):
        with tempfile.TemporaryDirectory() as directory:
            def git(*args):
                return subprocess.check_output(["git", *args], cwd=directory)
            git("init", "-q")
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@example.test")
            Path(directory, "Dockerfile").write_text("FROM scratch\n")
            git("add", ".")
            git("commit", "-qm", "Initial")
            first = fingerprints(directory, "HEAD")
            git("commit", "--allow-empty", "-qm", "No image changes")
            self.assertEqual(first, fingerprints(directory, "HEAD"))
            git("rm", "-q", "Dockerfile")
            git("commit", "-qm", "Delete build input")
            self.assertNotEqual(first["image_fingerprint"], fingerprints(directory, "HEAD")["image_fingerprint"])


class TrustTests(unittest.TestCase):
    def test_only_successful_push_ci_for_exact_current_main_from_same_repo_is_accepted(self):
        sha = "a" * 40
        deployment = {"task": "backend-cd", "environment": "backend-production", "sha": sha,
                      "creator": {"login": "github-actions[bot]"}}
        run = {"path": ".github/workflows/ci.yml", "event": "push", "status": "completed",
               "conclusion": "success", "head_branch": "main", "head_sha": sha,
               "head_repository": {"full_name": "fixture/app"}}
        self.assertTrue(validate(deployment, run, "fixture/app", "main", sha))
        for changes in ({"event": "pull_request"}, {"event": "workflow_dispatch"}, {"conclusion": "failure"},
                        {"path": ".github/workflows/other.yml"}, {"head_branch": "feature"},
                        {"head_sha": "b" * 40}, {"head_repository": {"full_name": "stranger/app"}}):
            self.assertFalse(validate(deployment, {**run, **changes}, "fixture/app", "main", sha), changes)
        self.assertFalse(validate(deployment, run, "fixture/app", "main", "b" * 40))
        self.assertFalse(validate({**deployment, "creator": {"login": "stranger"}}, run, "fixture/app", "main", sha))

    def test_automerge_requires_owner_authorship_or_exact_head_approval_and_owner_status(self):
        sha = "a" * 40
        owner_pr = {"number": 10, "draft": False, "auto_merge": None, "user": {"login": "rdougla3"},
                    "head": {"sha": sha, "repo": {"fork": False}}}
        fork_pr = {"number": 11, "draft": False, "auto_merge": None, "user": {"login": "contributor"},
                   "head": {"sha": sha, "repo": {"fork": True}}}
        self.assertTrue(owner_authorized(owner_pr, [], "rdougla3"))
        self.assertFalse(owner_authorized(fork_pr, [], "rdougla3"))
        self.assertTrue(owner_authorized(
            fork_pr, [{"user": {"login": "rdougla3"}, "state": "APPROVED", "commit_id": sha}], "rdougla3"))
        self.assertFalse(owner_authorized(
            fork_pr, [{"user": {"login": "rdougla3"}, "state": "APPROVED", "commit_id": "b" * 40}], "rdougla3"))
        self.assertFalse(owner_authorized(
            fork_pr, [
                {"user": {"login": "rdougla3"}, "state": "APPROVED", "commit_id": sha},
                {"user": {"login": "rdougla3"}, "state": "CHANGES_REQUESTED", "commit_id": sha},
            ], "rdougla3"))

        calls = []
        def fake_api(repo, path, body=None, paginate=False):
            if path.startswith("pulls?"):
                return [
                    owner_pr,
                    {**fork_pr, "number": 12, "auto_merge": {"enabled_by": {"login": "rdougla3"}}},
                ]
            if path.startswith("pulls/12/reviews"):
                return [{"user": {"login": "rdougla3"}, "state": "APPROVED", "commit_id": "b" * 40}]
            if path == f"commits/{sha}/status":
                return {"statuses": [{"context": "Owner Authorization", "state": "success"}]}
            raise AssertionError(path)

        def record_cmd(cmd, **kw):
            calls.append(tuple(cmd))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with tempfile.TemporaryDirectory() as temp_dir, \
             patch("backend_agent.api", side_effect=fake_api), \
             patch("backend_agent.subprocess.run", side_effect=record_cmd):
            automerge_pull_requests({"repository": "rdougla3/reactive-apply", "branch": "main"}, Path(temp_dir))
            # Second poll with same head SHA skips re-invoking gh pr merge on already-attempted SHA.
            automerge_pull_requests({"repository": "rdougla3/reactive-apply", "branch": "main"}, Path(temp_dir))

        self.assertIn(("gh", "pr", "merge", "10", "-R", "rdougla3/reactive-apply",
                       "--auto", "--merge", "--match-head-commit", sha), calls)
        self.assertIn(("gh", "pr", "merge", "12", "-R", "rdougla3/reactive-apply", "--disable-auto"), calls)
        self.assertEqual(len([c for c in calls if "--auto" in c]), 1)


class RolloutTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config = {"directory": self.temp.name, "image_repository": "fixture/backend",
                       "container_prefix": "backend", "daemon": "daemon", "router": "router",
                       "health_url": "http://fixture/health", "public_health_url": "https://fixture/health",
                       "drain_seconds": 0}
        self.controller = Deployment(self.config)
        self.old = {"container": "old", "revision": "a" * 40, "image": "fixture:old",
                    "image_fingerprint": "old-image", "database_fingerprint": "old-database"}
        atomic_json(self.controller.state_path, self.old)
        self.events = []
        self.running = {"old": True, "daemon": True}
        self.inputs = {"image_fingerprint": "new-image", "database_fingerprint": "old-database"}
        self.sha = "b" * 40
        self.candidate = "backend-" + self.sha[:12]
        self.failed_health = None
        self.controller.docker = self.docker
        self.controller.health = self.health
        self.controller.direct_health = lambda name, revision: self.health("direct:" + name, revision)
        self.controller.route = lambda name, maintenance=False: self.events.append(("route", name, maintenance))
        self.controller.verify_head = lambda revision: self.events.append(("verify_head", revision))
        self.controller.running = lambda name: self.running.get(name, False)
        self.controller.start = self.start
        self.controller.stop = self.stop
        self.controller.remove = lambda name: self.events.append(("remove", name))
        self.controller.backup = lambda path: self.events.append(("backup", str(path)))
        self.controller.restore = lambda path: self.events.append(("restore", str(path)))
        self.controller.backup_data = lambda path, image: self.events.append(("backup_data", str(path)))
        self.controller.restore_data = lambda path, image: self.events.append(("restore_data", str(path)))
        self.mock_run = patch("backend.subprocess.run", side_effect=self.command)
        self.mock_run.start()
        self.addCleanup(self.mock_run.stop)

    def command(self, command, **kwargs):
        self.events.append(("command", tuple(command)))
        return subprocess.CompletedProcess(command, 0)

    def docker(self, *args, **kwargs):
        self.events.append(("docker", *args))
        return b""

    def start(self, name, image):
        self.events.append(("start", name))
        self.running[name] = True

    def stop(self, name):
        self.events.append(("stop", name))
        self.running[name] = False

    def health(self, url, revision, timeout=None):
        self.events.append(("health", url, revision))
        if self.failed_health == (url, revision):
            raise RuntimeError("unhealthy")
        return {"storage": {"type": "local"}}

    def deploy(self):
        return self.controller.deploy(Path(self.temp.name), self.sha, self.inputs)

    def index(self, prefix):
        return next(i for i, event in enumerate(self.events) if event[:len(prefix)] == prefix)

    def test_unchanged_image_skips_build_and_replacement_and_checks_existing_health(self):
        self.inputs["image_fingerprint"] = "old-image"
        self.assertTrue(self.deploy().startswith("Skipped:"))
        self.assertEqual(self.events, [("health", self.config["health_url"], self.old["revision"])])

    def test_parallel_candidate_is_ready_before_switch_and_old_stops_only_after_public_health(self):
        self.assertIn("alongside", self.deploy())
        self.assertLess(self.index(("start", self.candidate)), self.index(("route", self.candidate)))
        self.assertLess(self.index(("health", "direct:" + self.candidate)), self.index(("route", self.candidate)))
        self.assertLess(self.index(("health", self.config["public_health_url"], self.sha)), self.index(("stop", "old")))
        self.assertLess(self.index(("stop", "old")), self.index(("docker", "rm", "-f", "old")))
        self.assertNotIn(("stop", "daemon"), self.events)
        self.assertEqual(self.controller.state()["revision"], self.sha)

    def test_failed_candidate_restores_old_route_without_stopping_old(self):
        self.failed_health = ("direct:" + self.candidate, self.sha)
        with self.assertRaisesRegex(RuntimeError, "unhealthy"):
            self.deploy()
        self.assertNotIn(("stop", "old"), self.events)
        self.assertNotIn(("docker", "rm", "-f", "old"), self.events)
        self.assertIn(("route", "old", False), self.events)
        self.assertEqual(self.controller.state(), self.old)

    def test_failed_public_probe_rolls_back_parallel_candidate(self):
        self.failed_health = (self.config["public_health_url"], self.sha)
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertLess(self.index(("route", self.candidate)), self.index(("route", "old")))
        self.assertNotIn(("docker", "rm", "-f", "old"), self.events)
        self.assertEqual(self.controller.state(), self.old)

    def test_database_build_finishes_before_writers_stop_and_backup_precedes_migrations(self):
        self.inputs["database_fingerprint"] = "new-db"
        self.assertIn("database backup", self.deploy())
        self.assertLess(self.index(("command",)), self.index(("stop", "daemon")))
        self.assertLess(self.index(("stop", "daemon")), self.index(("backup",)))
        self.assertLess(self.index(("stop", "old")), self.index(("backup",)))
        self.assertLess(self.index(("backup",)), self.index(("start", self.candidate)))
        self.assertLess(self.index(("backup_data",)), self.index(("start", self.candidate)))
        self.assertIn(("route", self.candidate, True), self.events)
        self.assertLess(self.index(("health", self.config["public_health_url"], self.sha)),
                        self.index(("route", self.candidate, False)))
        self.assertLess(self.index(("route", self.candidate, False)), self.index(("docker", "rm", "-f", "old")))
        self.assertIn(("docker", "start", "daemon"), self.events)

    def test_failed_database_release_restores_backup_before_old_image_and_reopens_only_when_healthy(self):
        self.inputs["database_fingerprint"] = "new-db"
        self.failed_health = ("direct:" + self.candidate, self.sha)
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertLess(self.index(("remove", self.candidate)), self.index(("restore",)))
        self.assertLess(self.index(("restore",)), self.index(("docker", "start", "old")))
        self.assertLess(self.index(("restore_data",)), self.index(("docker", "start", "old")))
        self.assertLess(self.index(("health", "direct:old")), self.index(("route", "old")))
        self.assertEqual(self.controller.state(), self.old)

    def test_failed_backup_does_not_restore_incomplete_dump_or_start_new_image(self):
        self.inputs["database_fingerprint"] = "new-db"
        def failed_backup(path):
            raise RuntimeError("backup failed")
        self.controller.backup = failed_backup
        with self.assertRaisesRegex(RuntimeError, "backup failed"):
            self.deploy()
        self.assertFalse(any(event[0] in ("restore", "start") for event in self.events))
        self.assertIn(("docker", "start", "old"), self.events)

    def test_build_failure_leaves_current_backend_untouched(self):
        def fail(command, **kwargs):
            return subprocess.CompletedProcess(command, 1)
        with patch("backend.subprocess.run", side_effect=fail):
            with self.assertRaisesRegex(RuntimeError, "Image build failed"):
                self.deploy()
        self.assertEqual(self.events, [])

    def test_database_release_with_remote_storage_stops_before_any_writer_or_traffic_change(self):
        self.inputs["database_fingerprint"] = "new-db"
        self.controller.health = lambda *args: {"storage": {"type": "s3"}}
        with self.assertRaisesRegex(RuntimeError, "storage recovery plan"):
            self.deploy()
        self.assertFalse(any(event[0] in ("stop", "route", "start") for event in self.events))

    def test_interrupted_database_transaction_recovers_before_next_release(self):
        transaction = {"previous": copy.deepcopy(self.old), "candidate": self.candidate,
                       "database": True, "backup_ready": True, "candidate_started": True,
                       "backup": str(Path(self.temp.name, "backup.dump")), "daemon_was_running": True}
        self.controller.journal(transaction)
        self.controller.recover()
        self.assertIn(("restore", transaction["backup"]), self.events)
        self.assertFalse(self.controller.journal_path.exists())

    def test_committed_transaction_finishes_activation_without_database_restore(self):
        new = {**self.old, "revision": self.sha, "container": self.candidate}
        atomic_json(self.controller.state_path, new)
        transaction = {"previous": self.old, "candidate": self.candidate, "database": True, "committed": True}
        self.controller.journal(transaction)
        self.controller.recover()
        self.assertIn(("route", self.candidate, False), self.events)
        self.assertIn(("docker", "rm", "-f", "old"), self.events)
        self.assertFalse(any(event[0] == "restore" for event in self.events))

    def test_committed_cleanup_tolerates_already_removed_old_container_on_retry(self):
        new = {**self.old, "revision": self.sha, "container": self.candidate}
        atomic_json(self.controller.state_path, new)
        self.controller.exists = lambda name: False
        transaction = {"previous": self.old, "candidate": self.candidate, "database": False, "committed": True}
        self.controller.journal(transaction)
        self.controller.recover()
        self.assertIn(("route", self.candidate, False), self.events)
        self.assertNotIn(("stop", "old"), self.events)
        self.assertNotIn(("docker", "rm", "-f", "old"), self.events)
        self.assertFalse(self.controller.journal_path.exists())

    def test_retry_after_completed_rollback_never_restores_over_new_user_writes(self):
        transaction = {"previous": self.old, "candidate": self.candidate, "database": True,
                       "rollback_committed": True, "daemon_was_running": True}
        self.controller.journal(transaction)
        self.controller.recover()
        self.assertFalse(any(event[0] in ("restore", "restore_data", "remove") for event in self.events))
        self.assertIn(("route", "old", False), self.events)
        self.assertFalse(self.controller.journal_path.exists())

    def test_router_maintenance_only_exposes_health_and_rejects_injected_names(self):
        config = router_config("backend", maintenance=True)
        self.assertIn("location = /api/health", config)
        self.assertIn("return 503", config)
        with self.assertRaises(ValueError):
            router_config("backend; malicious")

    def test_active_backend_health_recovery_is_delayed_bounded_and_skips_rollout_transactions(self):
        container = {"Id": "fixture", "State": {"Running": True, "StartedAt": "initial",
                                                  "Health": {"Status": "unhealthy"}}}
        self.controller.inspect = lambda name: container
        for now in (1000, 1100, 1121, 1150, 1722, 2323, 3000):
            with patch("backend.time.time", return_value=now):
                self.controller.recover_health()
        restarts = [event for event in self.events if event[:2] == ("docker", "restart")]
        self.assertEqual(len(restarts), 3)
        self.controller.journal({"in_progress": True})
        with patch("backend.time.time", return_value=5000):
            self.controller.recover_health()
        self.assertEqual(len([event for event in self.events if event[:2] == ("docker", "restart")]), 3)

    def test_backend_health_recovery_resets_when_container_becomes_healthy(self):
        container = {"Id": "fixture", "State": {"Running": True, "StartedAt": "initial",
                                                  "Health": {"Status": "unhealthy"}}}
        self.controller.inspect = lambda name: container
        with patch("backend.time.time", return_value=1000):
            self.controller.recover_health()
        container["State"]["Health"]["Status"] = "healthy"
        with patch("backend.time.time", return_value=1100):
            self.controller.recover_health()
        container["State"]["Health"]["Status"] = "unhealthy"
        with patch("backend.time.time", return_value=1200):
            self.controller.recover_health()
        self.assertFalse(any(event[:2] == ("docker", "restart") for event in self.events))

    def test_daemon_only_change_syncs_bind_mount_restarts_daemon_and_keeps_backend_revision(self):
        src_root = Path(self.temp.name, "src")
        src_daemon = src_root / "services" / "daemon"
        src_daemon.mkdir(parents=True)
        (src_daemon / "daemon.py").write_text("# updated daemon\n")
        (src_daemon / "mail_sync.py").write_text("# fixed 404\n")
        mount_dir = Path(self.temp.name, "mounted-daemon")
        mount_dir.mkdir()
        (mount_dir / "daemon.py").write_text("# old daemon\n")
        (mount_dir / "mail_sync.py").write_text("# old mail sync\n")
        self.controller.inspect = lambda name: {
            "Mounts": [{"Type": "bind", "Source": str(mount_dir), "Destination": "/opt/applicant-daemon"}]
        }
        self.inputs = {
            "image_fingerprint": "old-image",
            "database_fingerprint": "old-database",
            "daemon_fingerprint": "new-daemon",
        }
        outcome = self.controller.deploy(src_root, self.sha, self.inputs)
        self.assertEqual(outcome, "Deployed daemon update")
        self.assertEqual((mount_dir / "mail_sync.py").read_text(), "# fixed 404\n")
        self.assertFalse(any(event[0] == "command" for event in self.events))
        self.assertIn(("docker", "restart", "--time", "30", "daemon"), self.events)
        # Backend revision stays at the running container's APP_REVISION so future health checks pass.
        self.assertEqual(self.controller.state()["revision"], self.old["revision"])
        self.assertEqual(self.controller.state()["daemon_fingerprint"], "new-daemon")
        self.assertEqual(self.controller.state()["daemon_revision"], self.sha)

    def test_combined_backend_and_daemon_change_updates_daemon_after_backend_activation(self):
        src_root = Path(self.temp.name, "src-combined")
        src_daemon = src_root / "services" / "daemon"
        src_daemon.mkdir(parents=True)
        (src_daemon / "daemon.py").write_text("# combined daemon\n")
        (src_daemon / "mail_sync.py").write_text("# combined mail sync\n")
        mount_dir = Path(self.temp.name, "mounted-combined")
        mount_dir.mkdir()
        (mount_dir / "daemon.py").write_text("# old\n")
        self.controller.inspect = lambda name: {
            "Mounts": [{"Type": "bind", "Source": str(mount_dir), "Destination": "/opt/applicant-daemon"}]
        }
        self.inputs = {
            "image_fingerprint": "new-image",
            "database_fingerprint": "old-database",
            "daemon_fingerprint": "new-daemon",
        }
        outcome = self.controller.deploy(src_root, self.sha, self.inputs)
        self.assertIn("alongside", outcome)
        self.assertIn("daemon update", outcome)
        self.assertEqual((mount_dir / "mail_sync.py").read_text(), "# combined mail sync\n")
        self.assertLess(self.index(("route", self.candidate)), self.index(("docker", "restart", "--time", "30", "daemon")))
        self.assertEqual(self.controller.state()["revision"], self.sha)
        self.assertEqual(self.controller.state()["daemon_fingerprint"], "new-daemon")


if __name__ == "__main__":
    unittest.main()
