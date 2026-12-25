# syntax=docker/dockerfile:1
# ---- the libraries and the search model ----
FROM python:3.11-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /bin/
WORKDIR /app
# Compiled here, so the Pi doesn't do it at every start. Unchecked hashes keep the files the
# same from one build to the next, so the Pi doesn't download them again.
ENV UV_COMPILE_BYTECODE=1 \
    PYC_INVALIDATION_MODE=UNCHECKED_HASH \
    FASTEMBED_CACHE_PATH=/app/.fastembed_cache
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
# In the image so that searching needs no internet. search_index reads the same variable.
RUN .venv/bin/python -c "import os; from fastembed import TextEmbedding; TextEmbedding(model_name='BAAI/bge-small-en-v1.5', cache_dir=os.environ['FASTEMBED_CACHE_PATH'])"

# ---- the app ----
FROM python:3.11-slim
WORKDIR /app
# Runs as uid 10001, like the dashboard; the data folder (instance/, mounted
# from the Pi) must belong to it. The search model takes a lock as it loads.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app \
    && install -d -o app -g app instance \
    && python -m compileall -q --invalidation-mode unchecked-hash /usr/local/lib/python3.11
COPY --from=build /app/.venv .venv
COPY --from=build --chown=app:app /app/.fastembed_cache .fastembed_cache
# The code last: it's all an ordinary push changes, so it's all the Pi downloads.
COPY . .
RUN python -m compileall -q -x '\.venv' .
USER app
ENV HOME=/tmp \
    FASTEMBED_CACHE_PATH=/app/.fastembed_cache \
    FLASK_ENV=production \
    FLASK_APP=app:create_app

EXPOSE 5002
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=1s CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/5002 && printf 'GET /healthz HTTP/1.0\\r\\n\\r\\n' >&3 && read -r _ code _ <&3 && [ \"$code\" = 200 ]"]

# Apply pending migrations, then start the Flask application via Gunicorn.
# One worker with threads: each worker loads its own copy of the search model (~150 MB),
# and the Pi has 1.8 GB for the whole stack.
CMD ["sh", "-c", ".venv/bin/flask db upgrade && exec .venv/bin/gunicorn 'app:create_app()' --bind 0.0.0.0:5002 --workers 1 --threads 8 --timeout 120 --worker-class gthread --access-logfile -"]
