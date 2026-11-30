FROM oven/bun:1.4.4

WORKDIR /app

# Prisma's migration engine links against OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
# prisma.config.ts requires DATABASE_URL to be set, but generate never connects.
RUN DATABASE_URL=postgresql://build@localhost/build bunx prisma generate \
    && sed -i 's/\r$//' entrypoint.sh && chmod +x entrypoint.sh

EXPOSE 8000

ENTRYPOINT ["./entrypoint.sh"]
CMD ["bun", "src/server.ts"]
