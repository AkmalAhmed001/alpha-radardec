#!/usr/bin/env bash
set -euo pipefail

# Safely archive CloudWatch logs, analyze them, and shut down the old AWS Alpha Radar deployment.
#
# Usage:
#   bash deploy/aws/shutdown-old-alpha.sh [options]
#
# Options:
#   --stack-name NAME      CloudFormation stack name (default: alpha-radar-v7)
#   --region REGION        AWS region (default: ap-southeast-2)
#   --account-id ID        Expected AWS account ID (default: 764277692846; pass "any" to skip check)
#   --mode MODE            "stop" (default: scale ECS to 0 & stop RDS, keep stack/logs)
#                          or "delete-stack" (export logs first, then delete CloudFormation stack)
#   --keep-rds-running     In "stop" mode, leave RDS running instead of stopping it
#   --days N               Number of days of CloudWatch logs to export (default: 30)
#   --output-dir DIR       Local archive directory (default: aws-logs-archive/<stack>-<utc-ts>)
#   --dry-run              Inspect and export logs, but do not stop or delete any AWS resources

STACK_NAME="alpha-radar-v7"
REGION="ap-southeast-2"
ACCOUNT_ID="764277692846"
MODE="stop"
STOP_RDS="true"
DAYS="30"
OUTPUT_DIR=""
DRY_RUN="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stack-name) STACK_NAME="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --account-id) ACCOUNT_ID="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --keep-rds-running) STOP_RDS="false"; shift ;;
    --days) DAYS="$2"; shift 2 ;;
    --output-dir) OUTPUT_DIR="$2"; shift 2 ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help)
      sed -n '3,18p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$MODE" != "stop" && "$MODE" != "delete-stack" ]]; then
  echo "ERROR: --mode must be 'stop' or 'delete-stack' (got '$MODE')." >&2
  exit 1
fi

if ! command -v aws >/dev/null 2>&1; then
  echo "ERROR: AWS CLI v2 is required. Run in AWS CloudShell or install AWS CLI v2." >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "ERROR: jq is required to export and format CloudWatch log events." >&2
  exit 1
fi

CALLER_ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
if [[ "$ACCOUNT_ID" != "any" && "$CALLER_ACCOUNT" != "$ACCOUNT_ID" ]]; then
  echo "ERROR: Active AWS credentials belong to account $CALLER_ACCOUNT, expected $ACCOUNT_ID." >&2
  echo "Pass --account-id $CALLER_ACCOUNT if this is intentional." >&2
  exit 1
fi

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
if [[ -z "$OUTPUT_DIR" ]]; then
  OUTPUT_DIR="aws-logs-archive/${STACK_NAME}-${TIMESTAMP}"
fi
mkdir -p "$OUTPUT_DIR"

echo "================================================================="
echo "Alpha Radar — Old AWS Shutdown & Log Preservation"
echo "  Account:    $CALLER_ACCOUNT"
echo "  Region:     $REGION"
echo "  Stack:      $STACK_NAME"
echo "  Mode:       $MODE (dry-run=$DRY_RUN)"
echo "  Archive:    $OUTPUT_DIR"
echo "================================================================="

# Compute start timestamp in epoch milliseconds (portable across GNU/BSD date via python3/node fallback)
START_TIME_MS="$(
  if command -v node >/dev/null 2>&1; then
    node -e "console.log(Date.now() - Number(process.argv[1]) * 86400000)" "$DAYS"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import time, sys; print(int((time.time() - int(sys.argv[1]) * 86400) * 1000))" "$DAYS"
  else
    echo $(( ($(date +%s) - DAYS * 86400) * 1000 ))
  fi
)"

export_log_group() {
  local group_name="$1"
  local prefix="$2"

  if ! aws logs describe-log-groups \
      --region "$REGION" \
      --log-group-name-prefix "$group_name" \
      --query "logGroups[?logGroupName=='${group_name}'].logGroupName" \
      --output text | grep -qx "$group_name"; then
    echo "  - Log group not found: $group_name (skipping)"
    return 0
  fi

  echo "  - Exporting CloudWatch log group: $group_name (last ${DAYS}d)..."
  local json_file="${OUTPUT_DIR}/${prefix}.json"
  local log_file="${OUTPUT_DIR}/${prefix}.log"

  aws logs filter-log-events \
    --region "$REGION" \
    --log-group-name "$group_name" \
    --start-time "$START_TIME_MS" \
    --output json > "$json_file"

  jq -r '.events[]? | [(.timestamp / 1000 | strftime("%Y-%m-%dT%H:%M:%SZ")), (.logStreamName // "-"), (.message | gsub("\r?\n$"; ""))] | @tsv' \
    "$json_file" > "$log_file"

  local line_count
  line_count="$(wc -l < "$log_file" | tr -d ' ')"
  echo "    Exported ${line_count} events -> ${log_file}"
}

echo "[1/4] Inspecting stack & resource metadata..."
STACK_EXISTS="false"
if aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK_NAME" > "${OUTPUT_DIR}/stack-description.json" 2>/dev/null; then
  STACK_EXISTS="true"
  aws cloudformation list-stack-resources --region "$REGION" --stack-name "$STACK_NAME" > "${OUTPUT_DIR}/stack-resources.json"
  ECS_CLUSTER="$(jq -r '.Stacks[0].Outputs[]? | select(.OutputKey=="EcsClusterName") | .OutputValue' "${OUTPUT_DIR}/stack-description.json")"
  ECS_SERVICE="$(jq -r '.Stacks[0].Outputs[]? | select(.OutputKey=="EcsServiceName") | .OutputValue' "${OUTPUT_DIR}/stack-description.json")"
  RDS_INSTANCE_ID="$(jq -r '.StackResourceSummaries[]? | select(.ResourceType=="AWS::RDS::DBInstance") | .PhysicalResourceId' "${OUTPUT_DIR}/stack-resources.json")"
  LOG_GROUP_NAME="$(jq -r '.StackResourceSummaries[]? | select(.ResourceType=="AWS::Logs::LogGroup") | .PhysicalResourceId' "${OUTPUT_DIR}/stack-resources.json")"
else
  echo "  - Stack '$STACK_NAME' not found in $REGION; falling back to conventional resource names."
  ECS_CLUSTER="${STACK_NAME}-cluster"
  ECS_SERVICE="${STACK_NAME}-service"
  RDS_INSTANCE_ID=""
  LOG_GROUP_NAME="/ecs/${STACK_NAME}"
fi

LOG_GROUP_NAME="${LOG_GROUP_NAME:-/ecs/${STACK_NAME}}"
echo "  - ECS Cluster: ${ECS_CLUSTER:-<none>}"
echo "  - ECS Service: ${ECS_SERVICE:-<none>}"
echo "  - RDS Instance: ${RDS_INSTANCE_ID:-<none>}"
echo "  - Log Group: ${LOG_GROUP_NAME}"

if [[ -n "${ECS_CLUSTER:-}" && -n "${ECS_SERVICE:-}" ]]; then
  aws ecs describe-services --region "$REGION" --cluster "$ECS_CLUSTER" --services "$ECS_SERVICE" \
    > "${OUTPUT_DIR}/ecs-service.json" 2>/dev/null || true
  aws ecs list-tasks --region "$REGION" --cluster "$ECS_CLUSTER" --service-name "$ECS_SERVICE" \
    > "${OUTPUT_DIR}/ecs-tasks.json" 2>/dev/null || true
fi

echo "[2/4] Preserving CloudWatch logs locally..."
export_log_group "$LOG_GROUP_NAME" "ecs-app-logs"
if [[ -n "${RDS_INSTANCE_ID:-}" ]]; then
  export_log_group "/aws/rds/instance/${RDS_INSTANCE_ID}/postgresql" "rds-postgresql-logs"
fi

echo "[3/4] Running automated log analysis..."
if command -v node >/dev/null 2>&1 && [[ -f "scripts/analyze-aws-logs.mjs" ]]; then
  node scripts/analyze-aws-logs.mjs "$OUTPUT_DIR" --out "${OUTPUT_DIR}/analysis-report.md"
else
  echo "  - Skipping local analysis (node or scripts/analyze-aws-logs.mjs unavailable here)."
  echo "    Run later: node scripts/analyze-aws-logs.mjs \"${OUTPUT_DIR}\""
fi

echo "[4/4] Shutting down old AWS alpha deployment..."
if [[ "$DRY_RUN" == "true" ]]; then
  echo "  - DRY RUN enabled: no AWS resources were modified. Logs are archived in ${OUTPUT_DIR}."
  exit 0
fi

if [[ "$MODE" == "stop" ]]; then
  if [[ -n "${ECS_CLUSTER:-}" && -n "${ECS_SERVICE:-}" ]]; then
    echo "  - Scaling ECS service ${ECS_SERVICE} in ${ECS_CLUSTER} to desiredCount=0..."
    aws ecs update-service \
      --region "$REGION" \
      --cluster "$ECS_CLUSTER" \
      --service "$ECS_SERVICE" \
      --desired-count 0 >/dev/null
    aws ecs wait services-stable \
      --region "$REGION" \
      --cluster "$ECS_CLUSTER" \
      --services "$ECS_SERVICE"
    echo "  - ECS service scaled to 0 and stabilized."
  fi

  if [[ "$STOP_RDS" == "true" && -n "${RDS_INSTANCE_ID:-}" ]]; then
    RDS_STATUS="$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$RDS_INSTANCE_ID" --query 'DBInstances[0].DBInstanceStatus' --output text 2>/dev/null || echo "unknown")"
    if [[ "$RDS_STATUS" == "available" ]]; then
      echo "  - Stopping RDS instance ${RDS_INSTANCE_ID} (data & snapshots preserved)..."
      aws rds stop-db-instance --region "$REGION" --db-instance-identifier "$RDS_INSTANCE_ID" >/dev/null
      echo "  - RDS stop initiated (note: AWS automatically restarts stopped RDS instances after 7 days; use --mode delete-stack for permanent teardown)."
    else
      echo "  - RDS instance ${RDS_INSTANCE_ID} status is '${RDS_STATUS}'; skipping stop."
    fi
  fi
else
  if [[ "$STACK_EXISTS" != "true" ]]; then
    echo "  - Stack '$STACK_NAME' does not exist; nothing to delete."
    exit 0
  fi

  echo "  - Deleting CloudFormation stack '${STACK_NAME}' (RDS final snapshot will be created automatically; local logs archived in ${OUTPUT_DIR})..."
  aws cloudformation delete-stack --region "$REGION" --stack-name "$STACK_NAME"
  aws cloudformation wait stack-delete-complete --region "$REGION" --stack-name "$STACK_NAME"
  echo "  - Stack '${STACK_NAME}' deleted successfully."
  echo "  - Remember to review retained RDS snapshots and CloudWatch log group '${LOG_GROUP_NAME}' when you no longer need them."
fi

echo
echo "Done! Archived logs and analysis report are in: ${OUTPUT_DIR}"
