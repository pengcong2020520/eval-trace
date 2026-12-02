FROM node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
WORKDIR /app
ENV APP_HOST=0.0.0.0 APP_PORT=4317 APP_DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && node -e "const cp=require('node:child_process');const arch=process.arch;if(!['arm64','x64'].includes(arch))throw Error('Unsupported native architecture');cp.execFileSync('npm',['install','--no-save','--package-lock=false','@openai/codex-linux-'+arch+'@npm:@openai/codex@0.154.0-linux-'+arch],{stdio:'inherit'});require.resolve('@openai/codex-linux-'+arch+'/package.json')" && npm cache clean --force
COPY app ./app
COPY scripts ./scripts
RUN mkdir -p /data && chmod 700 /data
EXPOSE 4317
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 CMD node -e "fetch('http://127.0.0.1:4317/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "app/server/main.mjs"]
