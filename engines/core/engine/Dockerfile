FROM public.ecr.aws/docker/library/node:20-alpine

WORKDIR /app


COPY --from=workspace dist/engines/core/mcp-server/bundle /app/mcp
COPY --from=workspace dist/engines/core/api/bundle /app/api
COPY --from=workspace dist/engines/core/pilet/bundle /app/static
COPY --from=workspace engines/core/api/src/workflows /app/workflows
COPY start.sh /app/

EXPOSE 3000 3001

ENV STATIC_DIR=/app/static
ENV WORKFLOWS_DIR=/app/workflows
ENV API_PORT=3000
ENV MCP_PORT=3001

ARG MAT_ENGINE_CORE_VERSION=dev
ARG MAT_GIT_COMMIT_SHORT=
ENV MAT_ENGINE_CORE_VERSION=${MAT_ENGINE_CORE_VERSION}
ENV MAT_GIT_COMMIT_SHORT=${MAT_GIT_COMMIT_SHORT}
LABEL org.opencontainers.image.version=${MAT_ENGINE_CORE_VERSION}
LABEL org.opencontainers.image.revision=${MAT_GIT_COMMIT_SHORT}

CMD ["./start.sh"]
