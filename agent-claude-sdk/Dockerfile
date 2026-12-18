# Claude Agent SDK, as a Bot. Python rather than Bun because that is what the integration is published in,
# and the protocol is the only thing a Bot has to share with the others.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

WORKDIR /app

# Dependencies before source, so editing the Bot does not reinstall the framework. From the lock
# only (requirements.txt, compiled by scripts/python-locks.sh): every package at the version and
# hash it names, and nothing it does not, so a package PyPI releases today never reaches an image.
COPY agent-claude-sdk/requirements.txt ./
RUN pip install --no-cache-dir --require-hashes --no-deps -r requirements.txt

COPY agent-claude-sdk/src ./src
# A run's own key to OpenBot's model gateway, shared by every Python harness (src/run_model_proxy.py),
# and the one context room every engine keeps, with the table it reads (src/replay.py).
COPY shared/run_model_key.py shared/reasoning_tags.py shared/reasoning-tags.json shared/context_room.py shared/context_window.py shared/model_call_policy.py shared/model-call-policy.json shared/app_note.py /shared/
# Each step's thinking, carried in OpenBot's one format on the route the provider table gives
# (src/session.py).
COPY shared/reasoning_carry.py shared/progress_update.py shared/progress-update-rule.json /shared/

ENV PORT=4212
EXPOSE 4212
# 0.0.0.0, not `::`. uvicorn binds `::` as IPv6-only, with no v4-mapped addresses, so a container
# started that way refuses 127.0.0.1: the Compose healthcheck never passes and the server cannot
# reach the Bot. Measured, not assumed. Inside a container this is the container's own namespace,
# and Compose is what decides which host addresses it is published on.
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "4212"]
