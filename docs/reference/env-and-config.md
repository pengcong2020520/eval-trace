# Environment and configuration

| Variable | Type / default | Purpose | Classification |
| --- | --- | --- | --- |
| `APP_PORT` | Integer / 4317 | Local HTTP port | Public configuration |
| `APP_DATA_DIR` | Path / .data | Persistent SQLite and workspace root | Local data |
| `APP_HOST` | Address / 127.0.0.1 | HTTP bind address | Security boundary |
| `CI` | Boolean / unset | Test runner environment | Public configuration |

The MVP is a local replay application. Its demo accounts are demonstration data. No external model key is required or consumed.

Node.js 24 is required for the built-in SQLite implementation. Browser tests use the exact locked Playwright version. Workspaces, local credentials and generated evidence are ignored by Git.
