// 从 relay-server 目录执行 pm2 start deploy/ecosystem.config.cjs。
module.exports = {
  apps: [
    {
      name: 'coder-relay',
      cwd: require('node:path').resolve(__dirname, '..'),
      script: 'src/main.mjs',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      restart_delay: 2000,
      min_uptime: 10000,
      max_restarts: 10,
      wait_ready: true,
      listen_timeout: 10000,
      kill_timeout: 10000,
      out_file: '/dev/null',
      error_file: 'logs/relay-error.log',
      merge_logs: true,
      max_memory_restart: '256M',
      env: { NODE_ENV: 'production' },
    },
  ],
}
