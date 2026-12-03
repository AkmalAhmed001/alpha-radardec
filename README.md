# Alpha Radar V7.0 — Adaptive Momentum Scanner

**Runtime mode: scanner-only. Exchange order submission, live-position recovery, and trade monitoring are not part of the deployed server.** The application scans Binance USDT perpetual futures, calculates candidate signals and risk levels, persists the latest results, and exposes them through its dashboard/API.

The active AWS work for this repository lives on branch `fix/v7-scanner-only-aws`. The default branch `main` is unchanged until the changes are reviewed and merged.

## V7.0 scanning rules

| Setting | Rule |
|---|---|
| Scan cadence | 60 seconds, with no overlapping scan cycle |
| Universe | Dynamically discovered active Binance USDT-margined perpetual contracts |
| Liquidity gate | At least USD 5,000,000 24-hour quote volume |
| Candle depth | At least 200 candles for each of 15m, 1h and 4h |
| Primary entry timeframe | 15m only |
| Confirmation timeframe | 1h EMA20/EMA50 trend, RSI/MACD momentum and swing structure |
| Macro timeframe | 4h EMA20/EMA50 trend |
| Long RSI range | 22–48 |
| Short RSI range | 52–82 |
| Relative volume | RVOL20 at least 1.8x |
| ATR expansion | At least 1.10x recent baseline |
| Distance from session VWAP | 2–35% |
| VCI score | At least 60/100 |
| Total score | At least 65/100 |
| Stop loss | 2 × 15m ATR |
| Take profits | 1.5 ×, 3 × and 5 × 15m ATR |

The 15m evaluator calculates RSI, ATR, session VWAP, RVOL20, MACD histogram, swing highs/lows, breakout state, VCI and total score. The 1h timeframe must confirm direction, momentum and swing structure. The 4h timeframe supplies macro direction. There is **no 24-hour price-change discovery gate**; the 24h percentage is metadata only. The liquidity filter is independent of price change.

Thresholds are encoded in `src/lib/strategies/engine_v7_mtf.ts`. Signal outputs are research candidates, not claims of profitability. The scanner does not submit, modify, or cancel orders and does not simulate fills.

## Persistence

- Local development defaults to SQLite (`data.db`).
- When `DATABASE_URL` is set, runtime persistence uses PostgreSQL (for AWS, a private Amazon RDS PostgreSQL instance).
- Scanner results are stored in `scanner_results`, latest state per symbol.
- Completed scan-cycle counts and duration are stored in `scan_cycles`, with old cycle telemetry pruned after 30 days.
- When using RDS, configure `DATABASE_SSL=true` and use the verified RDS CA bundle. The Docker image includes the official global bundle and enables certificate verification.

## Local checks

Requires Node.js 20.

```bash
npm install
npm run lint
npm run build
npm run test:scanner
```

GitHub Actions runs these checks and validates the CloudFormation template with `cfn-lint`.

## AWS deployment

See [deploy/aws/README.md](deploy/aws/README.md).

The prepared CloudFormation template creates ECS Fargate, ECR, a new encrypted private RDS PostgreSQL database, Secrets Manager credentials, CloudWatch logs, VPC networking and a load balancer. GitHub Actions uses OIDC rather than stored long-lived AWS keys.

To activate the deployment, an AWS administrator must set up the OIDC deployment role, then configure the repository variables documented in the AWS guide:
- `AWS_ROLE_ARN`
- `AWS_REGION` (defaults to `ap-southeast-1`)
- `ALPHA_RADAR_ALLOWED_CLIENT_CIDR` (required; normally your public IP as `x.x.x.x/32`)
- `ALPHA_RADAR_CERTIFICATE_ARN` (recommended for HTTPS)

After this branch is reviewed and merged into `main`, a successful main-branch CI run triggers the AWS deployment workflow. No AWS resources are created simply by pushing this branch. AWS charges apply for running infrastructure, including ALB, Fargate, RDS, storage, logs and traffic.

## Legacy modules

Older strategy, live-execution and backtesting modules remain in the repository as legacy source files. They are not imported by the V7.0 scanner server. Do not enable or deploy those execution modules as part of this scanner-only service.
