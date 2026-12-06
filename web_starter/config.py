"""Deployment mode from environment. Local loopback-only stays the default.

HWT_DEPLOYMENT=hosted is for the Cloud Run service behind Firebase Hosting:
the peer is Google's front end (not loopback), so host and origin are checked
against explicit allowlists instead. Nothing here enables storage or accounts.
"""
from dataclasses import dataclass
import os


def _split(value):
    return frozenset(part.strip().lower() for part in value.split(",") if part.strip())


@dataclass(frozen=True)
class Deployment:
    hosted: bool = False
    allowed_hosts: frozenset = frozenset()
    allowed_origins: frozenset = frozenset()
    accounts: bool = False

    @property
    def mode(self):
        return "hosted_demo" if self.hosted else "local_demo"


def load_deployment(environ=None):
    environ = os.environ if environ is None else environ
    accounts = environ.get("HWT_ACCOUNTS", "off").strip().lower()
    if accounts not in ("off", "firebase"):
        raise ValueError("HWT_ACCOUNTS must be 'off' or 'firebase'")
    mode = environ.get("HWT_DEPLOYMENT", "local").strip().lower()
    if mode == "local":
        return Deployment(accounts=accounts == "firebase")
    if mode != "hosted":
        raise ValueError("HWT_DEPLOYMENT must be 'local' or 'hosted'")
    hosts = _split(environ.get("HWT_ALLOWED_HOSTS", ""))
    origins = _split(environ.get("HWT_ALLOWED_ORIGINS", ""))
    if not hosts or not origins:
        # Fail closed: a hosted process without allowlists must not start.
        raise ValueError("hosted mode requires HWT_ALLOWED_HOSTS and HWT_ALLOWED_ORIGINS")
    if any(not origin.startswith("https://") for origin in origins):
        raise ValueError("hosted origins must be https")
    return Deployment(hosted=True, allowed_hosts=hosts, allowed_origins=origins,
                      accounts=accounts == "firebase")
