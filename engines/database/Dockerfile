FROM public.ecr.aws/docker/library/node:20
# Debian based image: the Oracle Instant Client and the SQL Server tools need glibc.

# Install system dependencies
RUN apt-get update && apt-get install -y curl unzip bash libaio1

# Install Oracle Instant Client (for SQL*Plus connectivity to Oracle databases)
RUN curl -o /tmp/instantclient-basic.zip https://download.oracle.com/otn_software/linux/instantclient/instantclient-basic-linux-arm64.zip && \
    curl -o /tmp/instantclient-sqlplus.zip https://download.oracle.com/otn_software/linux/instantclient/instantclient-sqlplus-linux-arm64.zip && \
    unzip /tmp/instantclient-basic.zip -d /opt/oracle && \
    unzip -o /tmp/instantclient-sqlplus.zip -d /opt/oracle && \
    rm /tmp/instantclient-*.zip && \
    echo "/opt/oracle/instantclient_23_26" > /etc/ld.so.conf.d/oracle-instantclient.conf && \
    ldconfig

ENV ORACLE_HOME=/opt/oracle/instantclient_23_26
ENV LD_LIBRARY_PATH=/opt/oracle/instantclient_23_26
ENV PATH="$PATH:/opt/oracle/instantclient_23_26"
ENV TNS_ADMIN=/opt/oracle/instantclient_23_26/network/admin

# Install the SQL Server command-line tools (sqlcmd) for SQL Server connectivity.
# mssql-tools18 ships amd64/arm64 packages via the Microsoft apt repository.
RUN curl -fsSL https://packages.microsoft.com/keys/microsoft.asc | gpg --dearmor -o /usr/share/keyrings/microsoft-prod.gpg && \
    echo "deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/debian/12/prod bookworm main" \
      > /etc/apt/sources.list.d/mssql-release.list && \
    apt-get update && \
    ACCEPT_EULA=Y apt-get install -y mssql-tools18 unixodbc-dev && \
    rm -rf /var/lib/apt/lists/*

# sqlcmd from mssql-tools18 installs as /opt/mssql-tools18/bin/sqlcmd
ENV PATH="$PATH:/opt/mssql-tools18/bin"

# Trust the RDS certificate authorities so sqlcmd can verify RDS endpoints.
# update-ca-certificates reads one certificate per file, so the bundle is split.
RUN curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o /tmp/rds-global-bundle.pem && \
    awk '/BEGIN CERTIFICATE/{n++} {print > ("/usr/local/share/ca-certificates/rds-" n ".crt")}' /tmp/rds-global-bundle.pem && \
    update-ca-certificates && \
    rm /tmp/rds-global-bundle.pem

WORKDIR /app

# Install runtime dependencies (versions from packages/api/package.json)
COPY packages/api/package.json /app/package.json
RUN npm install --omit=dev --legacy-peer-deps

# Copy the pre-built bundled outputs (single-file bundles from rolldown/pilet build)
COPY dist/api/bundle /app/api
COPY dist/mcp-server/bundle /app/mcp
COPY dist/pilet/bundle /app/static

# Copy workflow definitions (paired .json + .bpmn files)
COPY packages/api/src/workflows /app/workflows

# Copy Oracle collector SQL scripts (not bundled by esbuild)
COPY packages/api/src/oracle-collector/scripts /app/api/scripts

# Copy SQL Server collector SQL scripts (not bundled by esbuild)
COPY packages/api/src/sql-server-collector/scripts /app/api/scripts

# Copy IaC generation templates
COPY packages/api/src/templates /app/templates

# Copy start script
COPY start.sh /app/
RUN chmod +x start.sh

# Create data directory
RUN mkdir -p /data

# Expose ports
EXPOSE 3000 3001

# Set environment variables
ENV NODE_ENV=production
ENV API_PORT=3000
ENV MCP_PORT=3001
ENV DATA_DIR=/data
ENV TODO_DB_PATH=/data/todos.db
ENV STATIC_DIR=/app/static
ENV WORKFLOWS_DIR=/app/workflows
ENV TEMPLATES_DIR=/app/templates/generate-iac/cdk-ts

ARG MAT_ENGINE_DATABASE_VERSION=dev
ARG MAT_GIT_COMMIT_SHORT=
ENV MAT_ENGINE_DATABASE_VERSION=${MAT_ENGINE_DATABASE_VERSION}
ENV MAT_GIT_COMMIT_SHORT=${MAT_GIT_COMMIT_SHORT}
LABEL org.opencontainers.image.version=${MAT_ENGINE_DATABASE_VERSION}
LABEL org.opencontainers.image.revision=${MAT_GIT_COMMIT_SHORT}

# Start both servers
CMD ["./start.sh"]
