# The OpenAI Agents SDK, as a Bot on a ChatGPT plan. Python because that is what OpenAI publishes the
# SDK in and what the AG-UI project publishes its integration for.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

WORKDIR /app

# Dependencies before source, so editing the Bot does not reinstall the framework. From the lock
# only (requirements.txt, compiled by scripts/python-locks.sh): every package at the version and
# hash it names, and nothing it does not, so a package PyPI releases today never reaches an image.
COPY agent-openai-agents/requirements.txt ./
RUN pip install --no-cache-dir --require-hashes --no-deps -r requirements.txt

COPY agent-openai-agents/src ./src

ENV PORT=4216
EXPOSE 4216
# 0.0.0.0, not `::`: uvicorn binds `::` as IPv6-only, and the Compose healthcheck and the server
# reach the Bot on IPv4.
CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "4216"]
