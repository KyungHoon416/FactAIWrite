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
    # Beta: member reviews are recorded but not capped (HWT_BETA_FREE=1).
    beta_free: bool = False
    # Opt-in activity counts (HWT_TRAFFIC=on). Turn on only after the privacy
    # notice is published; requires member accounts (Firestore).
    traffic: bool = False

    @property
    def mode(self):
        return "hosted_demo" if self.hosted else "local_demo"


def load_deployment(environ=None):
    environ = os.environ if environ is None else environ
    accounts = environ.get("HWT_ACCOUNTS", "off").strip().lower()
    if accounts not in ("off", "firebase"):
        raise ValueError("HWT_ACCOUNTS must be 'off' or 'firebase'")
    beta = environ.get("HWT_BETA_FREE", "0").strip().lower()
    if beta not in ("0", "1"):
        raise ValueError("HWT_BETA_FREE must be '0' or '1'")
    beta_free = beta == "1"
    traffic = environ.get("HWT_TRAFFIC", "off").strip().lower()
    if traffic not in ("off", "on"):
        raise ValueError("HWT_TRAFFIC must be 'off' or 'on'")
    if traffic == "on" and accounts != "firebase":
        raise ValueError("HWT_TRAFFIC=on requires HWT_ACCOUNTS=firebase")
    traffic = traffic == "on"
    mode = environ.get("HWT_DEPLOYMENT", "local").strip().lower()
    if mode == "local":
        return Deployment(accounts=accounts == "firebase", beta_free=beta_free, traffic=traffic)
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
                      accounts=accounts == "firebase", beta_free=beta_free, traffic=traffic)


def site_origins(environ=None, default="https://factaiwrite.web.app"):
    """(main origin, allowed site origins) for links back to the user site.

    HWT_PUBLIC_ORIGIN is the main domain; HWT_SITE_ORIGINS lists every domain the
    user site is served on (Firebase Hosting custom domains included).
    """
    environ = os.environ if environ is None else environ
    main = (environ.get("HWT_PUBLIC_ORIGIN", "").strip().rstrip("/") or default).lower()
    sites = tuple(o.strip().rstrip("/").lower() for o in environ.get("HWT_SITE_ORIGINS", "").split(",") if o.strip())
    return main, tuple(dict.fromkeys((main,) + sites))


def request_site(headers, main, sites):
    """The user-site origin this request came through, if it is one of ours; else the main one.

    Firebase Hosting forwards to Cloud Run with the run.app Host and passes the
    requested domain in X-Fh-Requested-Host / X-Forwarded-Host.
    """
    for name in ("x-fh-requested-host", "x-forwarded-host"):
        host = (headers.get(name) or "").split(",")[0].strip().lower()
        if host and "https://" + host in sites:
            return "https://" + host
    return main

