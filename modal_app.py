"""Runs the buy evals on Modal, on a schedule and on demand.

Deploy once with `modal deploy modal_app.py`. Each run checks out the current `main` of this repository before it
starts, so a merged change is picked up by the next run with no new deploy. A new deploy is needed only when this
file changes.

The keys come from the Modal secret `buy-evals`: ANTHROPIC_API_KEY, AGENTCARD_CLIENT_ID, AGENTCARD_CLIENT_SECRET,
SLACK_BOT_TOKEN, SLACK_EVALS_CHANNEL and BRAINTRUST_API_KEY. No eval run sends anything to Agnost: the runs below start
without Agnost's variable, whatever the secret holds.

Run by hand:
    modal run modal_app.py::core         # searches, conversations and the judge's own test
    modal run modal_app.py::everything   # the core set, the coverage matrix and the reviewed real asks
    modal run modal_app.py::purchases    # the cart and checkout evals side by side, then the store-account evals, three times each
    modal run modal_app.py::cart_pass    # only the cart and asked-once evals
"""

import os
import subprocess

import modal

REPO = "https://github.com/tiny-agent-company/commerce-sdk-eve-example.git"

# The evals that walk a purchase to its cart or its checkout step. They run once a day, on their own.
PURCHASE_TAGS = ["cart", "checkout", "asked-once", "refused-details", "store-account"]
WITHOUT_PURCHASES = [flag for tag in PURCHASE_TAGS for flag in ("--exclude-tag", tag)]

# The store-account evals run as the one test shopper the store test accounts are saved for (evals/lib/store-accounts.ts),
# in a run of their own, so every other purchase chat stays a shopper of its own with no account anywhere.
ACCOUNT_SHOPPER = "evals-store-accounts"

# The daily purchases run is three passes. The cart pass (cart and asked-once) and the checkout pass (checkout and
# refused-details) run side by side, each in its own container with two chats at a time. Once both end, the
# store-account pass runs alone, as the test shopper, one chat at a time, so two sign-ins with the same saved account never overlap.
CART_TAGS = ["cart", "asked-once"]
CHECKOUT_TAGS = ["checkout", "refused-details"]

# How long one pass may take, in seconds. Modal stops a function at its time limit, lets one be set to 24 hours at most,
# and a pass it stops reports nothing, since the reports go out when it ends. On 2026-11-28, with two chats at a time in
# one run, the cart evals took about two hours and the checkout evals about two and a half. Each run of an eval also has
# a limit of its own (20 minutes for a cart, 30 for a checkout), so one store that hangs cannot hold a pass. Eight hours
# leaves room for that. The scheduled run waits for its passes, so it gets their limits added up.
PASS_TIME_LIMIT = 8 * 60 * 60

# How many runs of the purchase evals eve holds at once in one pass. The three runs of one eval go one after another,
# never side by side, and no more than two chats run at once in a pass (evals/lib/one-after-another.ts): a supplier that
# prices one order at a time made later runs of an eval wait behind the first (2026-11-27). The sign-in failures once
# blamed on running several chats came from a per-server cap of Agentcard's own, fixed in #17966. A run waiting its turn
# uses nothing, so eve holds a few more than the two that chat.
PURCHASES_HELD_AT_ONCE = 6
HELD = ["--repeat", "3", "--max-concurrency", str(PURCHASES_HELD_AT_ONCE)]

# The store-account pass runs one chat at a time. All its runs are the one test shopper, and on 2026-11-29 two of its
# runs side by side ended each other's store sign-in links. So eve holds one run at a time and the evals' own cap on
# purchase chats (PURCHASE_CHATS_AT_ONCE, evals/lib/one-after-another.ts) is one.
ONE_AT_A_TIME = ["--repeat", "3", "--max-concurrency", "1"]

app = modal.App("buy-evals")
image = modal.Image.from_registry("node:24-slim", add_python="3.12").apt_install("git", "ca-certificates")
keys = [modal.Secret.from_name("buy-evals")]


def run_evals(*flags: str, shopper: str | None = None, chats_at_once: int | None = None) -> None:
    """Checks out main, installs it and runs `eve eval`. An eval that does not pass is reported to Slack and Braintrust by
    the evals themselves (exit code 1), so only a run that breaks fails the function. With `shopper`, every chat of the run
    is that one test shopper (EVAL_SHOPPER_ID, agent/tools/buy.ts). With `chats_at_once`, no more purchase chats than that
    run at once (PURCHASE_CHATS_AT_ONCE); otherwise two."""
    if not os.path.isdir("/evals"):
        subprocess.run(["git", "clone", "--depth", "1", REPO, "/evals"], check=True)
        subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd="/evals", check=True)
    # The example app records conversations in Agnost when AGNOST_ORG_ID is set. Eval chats are not shoppers, so they never go there.
    env = {key: value for key, value in os.environ.items() if not key.startswith("AGNOST_") and key != "EVAL_SHOPPER_ID"}
    if shopper:
        env["EVAL_SHOPPER_ID"] = shopper
    if chats_at_once is not None:
        env["PURCHASE_CHATS_AT_ONCE"] = str(chats_at_once)
    result = subprocess.run(["npx", "eve", "eval", "--strict", *flags], cwd="/evals", env=env)
    if result.returncode not in (0, 1):
        raise RuntimeError(f"eve eval broke with exit code {result.returncode}")


@app.function(image=image, secrets=keys, timeout=1800, cpu=2, memory=4096, retries=0, schedule=modal.Cron("17 */6 * * *", timezone="UTC"))
def core() -> None:
    """Every six hours: everything but the coverage matrix, the real asks and the cart and checkout evals."""
    run_evals("--exclude-tag", "matrix", "--exclude-tag", "real", *WITHOUT_PURCHASES)


@app.function(image=image, secrets=keys, timeout=3600, cpu=2, memory=4096, retries=0, schedule=modal.Cron("47 13 * * *", timezone="UTC"))
def everything() -> None:
    """Once a day: the core set, the coverage matrix and the reviewed real asks (at most REAL_ASKS_LIMIT of them). The cart
    and checkout evals have a daily run of their own below, because they take much longer."""
    run_evals(*WITHOUT_PURCHASES)


# Not preemptible: Modal stopped the purchases run twice on 2026-11-28, about two hours in, and started it again from
# its first eval each time, since its reports only go out when the run ends.
PASS = dict(image=image, secrets=keys, timeout=PASS_TIME_LIMIT, cpu=2, memory=4096, retries=0, nonpreemptible=True)


def selected(tags: list[str], evals: str) -> list[str]:
    """The tags of a pass, or only the evals named, by id and separated by spaces, to run part of a pass again."""
    return evals.split() if evals.strip() else [flag for tag in tags for flag in ("--tag", tag)]


@app.function(**PASS)
def cart_pass(evals: str = "") -> None:
    """The cart and asked-once evals, each sent three times, one run after another, two chats at a time."""
    run_evals(*selected(CART_TAGS, evals), *HELD)


@app.function(**PASS)
def checkout_pass(evals: str = "") -> None:
    """The checkout and refused-details evals, each sent three times, one run after another, two chats at a time."""
    run_evals(*selected(CHECKOUT_TAGS, evals), *HELD)


@app.function(**PASS)
def store_account_pass(evals: str = "") -> None:
    """The store-account evals, sent three times, as the test shopper the store accounts are saved for, one chat at a time."""
    run_evals(*selected(["store-account"], evals), *ONE_AT_A_TIME, shopper=ACCOUNT_SHOPPER, chats_at_once=1)


@app.function(image=image, secrets=keys, timeout=2 * PASS_TIME_LIMIT, cpu=0.25, memory=512, retries=0, nonpreemptible=True, schedule=modal.Cron("17 15 * * *", timezone="UTC"))
def purchases() -> None:
    """Once a day: the cart and checkout evals, each sent three times, so a store that gets through only some of the time
    shows as "passed 2 of 3" and not as a pass or a failure by luck. Each eval is a chat of several messages with a live
    store, and a store's own checkout can take minutes to price a cart, so they run apart from the other evals.

    The cart pass and the checkout pass run side by side, each with two chats at a time; the store-account pass runs once
    both have ended. Each pass reports to Slack and Braintrust on its own. A pass that breaks does not stop the others."""
    running = [cart_pass.spawn(), checkout_pass.spawn()]
    for call in running:
        try:
            call.get()
        except Exception as error:  # noqa: BLE001 - one broken pass must not cost the others their run
            print(f"a purchases pass broke: {error}")
    store_account_pass.remote()
