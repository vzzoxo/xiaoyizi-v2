# ==============================================================================
# xiaoyizi-v2 —— Docker 镜像构建文件
# 多阶段构建：builder 编译 better-sqlite3 原生模块，runtime 只带运行时产物
# ==============================================================================

# ---------- builder ----------
FROM node:22-bookworm-slim AS builder

# better-sqlite3 是原生模块，需要编译工具链
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---------- runtime ----------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    TZ=Asia/Shanghai

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY . .

# 数据目录：建议挂载持久卷到 /app/data，避免重启丢失数据
RUN mkdir -p /app/data /app/data/logs \
    && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "src/app.js"]
