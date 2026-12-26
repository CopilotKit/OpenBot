# The AWS Strands harness, as a Bot. The Strands Bot's image with strands-harness added and a
# different agent mounted; what the two share is copied from shared/.
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14

WORKDIR /app

# Dependencies before source, so editing the Bot does not reinstall the framework. From the lock
# only (requirements.txt, compiled by scripts/python-locks.sh). See agent-strands/Dockerfile.
COPY agent-strands-harness/requirements.txt ./
RUN pip install --no-cache-dir --require-hashes --no-deps -r requirements.txt

COPY agent-strands-harness/src ./src
COPY shared/model_providers.py shared/model-providers.json shared/model_call_policy.py shared/model-call-policy.json shared/run_model_key.py shared/reasoning_tags.py shared/reasoning-tags.json \
     shared/gemini_signatures.py shared/empty_turns.py \
     shared/strands_bot.py shared/strands_system_prompt.py shared/app_note.py /shared/

ENV PORT=4217
EXPOSE 4217
# 0.0.0.0, not `::`. See agent-strands/Dockerfile.
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "4217"]
