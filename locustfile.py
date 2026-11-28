import random
import uuid

from locust import HttpUser, between, task


class PromptProofCandidateUser(HttpUser):
    """Simulates concurrent candidates running practice assessments.

    Each simulated user registers its own candidate account (no shared demo accounts),
    starts a practice session on a global challenge and exercises the sandbox + autosave.

    Note: /api/auth/signup is rate-limited per IP (20 / 15 min). For large runs either
    spread load generators across IPs or pre-create accounts.
    """

    wait_time = between(1, 3)

    def on_start(self):
        email = f"loadtest-{uuid.uuid4().hex[:12]}@example.com"
        resp = self.client.post(
            "/api/auth/signup",
            json={"name": f"Load Test {random.randint(1000, 9999)}", "email": email, "password": uuid.uuid4().hex},
        )
        self.token = resp.json().get("token", "") if resp.ok else ""
        self.headers = {"Authorization": f"Bearer {self.token}"}
        self.session_id = None
        if not self.token:
            return
        challenges = self.client.get("/api/challenges", headers=self.headers).json().get("challenges", [])
        if not challenges:
            return
        sess = self.client.post(
            "/api/sessions",
            json={"challenge_id": random.choice(challenges)["id"], "language": "javascript"},
            headers=self.headers,
        )
        self.session_id = sess.json().get("session", {}).get("id") if sess.ok else None

    @task(3)
    def run_sandbox_tests(self):
        if self.session_id:
            self.client.post(f"/api/sessions/{self.session_id}/run", headers=self.headers, name="/api/sessions/:id/run")

    @task(2)
    def heartbeat_autosave(self):
        if self.session_id:
            self.client.post(
                f"/api/sessions/{self.session_id}/autosave", headers=self.headers, name="/api/sessions/:id/autosave"
            )

    @task(1)
    def landing_page_stats(self):
        self.client.get("/api/public/overview")
