# Google ADK, as a Bot. Python rather than Bun because that is what the integration is published in,
# and the protocol is the only thing a Bot has to share with the others.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

WORKDIR /app

# Dependencies before source, so editing the Bot does not reinstall the framework. From the lock
# only (requirements.txt, compiled by scripts/python-locks.sh): every package at the version and
# hash it names, and nothing it does not, so a package PyPI releases today never reaches an image.
COPY agent-adk/requirements.txt ./
RUN pip install --no-cache-dir --require-hashes --no-deps -r requirements.txt

COPY agent-adk/src ./src
COPY shared/model_providers.py shared/model-providers.json shared/model_call_policy.py shared/model-call-policy.json shared/run_model_key.py shared/reasoning_tags.py shared/reasoning-tags.json shared/gemini_signatures.py shared/progress_reminder.py shared/empty_turns.py shared/context_room.py shared/context_window.py shared/reasoning_carry.py shared/reasoning_wire.py /shared/

ENV PORT=4208
EXPOSE 4208
# 0.0.0.0, not `::`. uvicorn binds `::` as IPv6-only, with no v4-mapped addresses, so a container
# started that way refuses 127.0.0.1: the Compose healthcheck never passes and the server cannot
# reach the Bot. Measured, not assumed. Inside a container this is the container's own namespace,
# and Compose is what decides which host addresses it is published on.
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "4208"]
