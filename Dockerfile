FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PYTHONPATH=/app:/app/.claude/skills/a-better-goal-mode \
    ABGM_SKILLS_ROOT=/app/skills

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-default-groups --group server --no-install-project

COPY . .
RUN mkdir -p /app/skills \
    && cp -R .claude/skills/a-better-goal-mode /app/skills/ \
    && useradd --create-home app \
    && chown -R app /app

USER app
EXPOSE 8080
CMD ["python", "-m", "server.app"]
