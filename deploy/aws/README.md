# AWS deployment — Alpha Radar V7.0

This directory provisions only resources for **this repository**: `AkmalAhmed001/alpha-radardec`. The scanner deployment does not use or modify another Alpha Radar repository.

## What the stack creates

- ECS Fargate for the Node.js dashboard + scanner (one running task).
- A new encrypted Amazon RDS PostgreSQL database in private subnets.
- An ECR repository for immutable Docker images.
- Secrets Manager secrets for the database password and application API key.
- A public Application Load Balancer, private task ingress, retained 30-day CloudWatch logs, and a VPC.
- GitHub Actions deployment using OIDC; no permanent AWS access keys are stored in GitHub.

The task has no Binance API keys. The deployed code is permanently in scanner-only mode; exchange order submission, live-position recovery and trade monitoring are not part of the scan loop.

## One-time AWS/GitHub setup

1. The deployment workflow is pinned to `ap-southeast-2` (Sydney). The GitHub OIDC provider is account-global.
2. From AWS CloudShell or a trusted workstation authenticated to this account with IAM OIDC-provider/role creation permissions, run `bash deploy/aws/bootstrap-github-oidc.sh`. The script checks that the active credentials belong to account `764277692846`, creates the GitHub OIDC provider if missing, adds the `sts.amazonaws.com` audience if required, and creates `GitHubActionsDeployRole` with a trust condition limited to this repository's `main` branch. It prints the role ARN at the end.
   - Provider URL: `https://token.actions.githubusercontent.com`
   - Audience: `sts.amazonaws.com`
   - Role trust subject: `repo:AkmalAhmed001/alpha-radardec:ref:refs/heads/main`
   - The deployment role's regional infrastructure permissions are limited to `ap-southeast-2`; IAM role mutation/pass-role is scoped to the app's ECS task-execution role. Do not use long-lived AWS access keys in GitHub.
3. In this repository's **Settings → Secrets and variables → Actions → Variables**, add:
   - `AWS_ROLE_ARN`: ARN of the GitHub OIDC deployment role.
   - `AWS_STACK_NAME` (optional): CloudFormation stack name (defaults to `alpha-radar-v7`).
   - `ALPHA_RADAR_ALLOWED_CLIENT_CIDR` (required): restrict dashboard access to your IP/CIDR, preferably `x.x.x.x/32`. The infrastructure stack fails to create if this is missing; it deliberately does not expose the dashboard to everyone by default.
   - `ALPHA_RADAR_CERTIFICATE_ARN`: optional ACM certificate ARN in the chosen AWS region.
   - `ALPHA_RADAR_DASHBOARD_DOMAIN`: the exact fully qualified domain name covered by the certificate (for example `radar.example.com`).
   - `ALPHA_RADAR_HOSTED_ZONE_ID`: the Route 53 hosted zone ID for that domain.

   Set all three HTTPS variables together. The stack creates a Route 53 alias to the load balancer and redirects HTTP to the configured domain over HTTPS. The bootstrap policy intentionally omits Route 53 write access; before enabling a custom domain, add `route53:ChangeResourceRecordSets` scoped to that exact hosted-zone ARN (plus the needed hosted-zone read permission). Without a certificate/domain, the output uses the load balancer's HTTP URL; ingress remains restricted to the required client CIDR.
4. After the bootstrap script succeeds, copy its printed ARN into `AWS_ROLE_ARN`. Merge the verified changes into `main` (or run the workflow manually via `workflow_dispatch`); once CI passes on that push, the AWS workflow deploys the stack and activates one Fargate task.

If the AWS account is new, an administrator may need to create the OIDC provider and deployment role once before GitHub Actions can assume it. The workflow will fail closed if `AWS_ROLE_ARN` is missing or untrusted.

## Database configuration

The ECS task receives `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DATABASE_SSL=true`, and `RDS_CA_BUNDLE=/app/rds-global-bundle.pem` from CloudFormation; `DB_PASSWORD` comes from Secrets Manager. On startup, `ensureDatabaseSchema()` idempotently creates any missing PostgreSQL tables/columns/indexes so a freshly provisioned RDS instance boots cleanly.

The Docker image includes the official Amazon RDS global CA bundle and the PostgreSQL driver verifies the database certificate. The database is not public and accepts port 5432 only from the scanner task security group.

## Shutting down the old AWS Alpha version (with log archival & analysis)

Run from AWS CloudShell or a workstation authenticated to AWS account `764277692846`:

```bash
# 1. Safe shutdown (default): archives CloudWatch ECS + RDS logs locally,
#    runs automated log analysis, scales ECS to 0, and stops RDS.
bash deploy/aws/shutdown-old-alpha.sh --stack-name alpha-radar-v7

# 2. Full teardown (after reviewing archived logs & analysis-report.md):
bash deploy/aws/shutdown-old-alpha.sh --stack-name alpha-radar-v7 --mode delete-stack

# 3. Re-run log analysis at any time on an archived folder or single log file:
node scripts/analyze-aws-logs.mjs aws-logs-archive/<archive-dir>
```

The CloudWatch LogGroup in `deploy/aws/stack.yaml` is configured with `DeletionPolicy: Retain` and `RetentionInDays: 30`, and RDS uses `DeletionPolicy: Snapshot`, so neither logs nor database snapshots are lost during teardown.

## Verification

- `npm run lint`
- `npm run build`
- `npm run test:scanner`
- `npx vitest run src/lib/phase1.test.ts src/db/index.test.ts`
- `npm run check:scanner-only`
- Once deployed, `/api/health` is the unauthenticated ALB health check and `/api/status` reports scanner mode, candle depth, 60-second interval, and latest cycle summary.

## Costs and cleanup

This is not a free-tier guarantee. ALB, Fargate, RDS storage/compute, ECR, logs and network traffic can incur AWS charges. The default RDS size is a small development/test instance, not an HA production database. Multi-AZ is off intentionally to limit test cost.
