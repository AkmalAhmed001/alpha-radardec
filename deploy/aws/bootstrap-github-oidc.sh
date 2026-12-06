#!/usr/bin/env bash
set -euo pipefail

# Bootstrap the Alpha Radar GitHub Actions OIDC deploy role.
# Run from AWS CloudShell or a trusted admin workstation with AWS CLI v2 and
# IAM permissions to manage OIDC providers and roles in the target account.
#
# This repository was created before GitHub's immutable subject format rollout,
# so the trust subject uses repo:OWNER/REPO:ref:refs/heads/main.
ACCOUNT_ID="764277692846"
REGION="ap-southeast-2"
ROLE_NAME="GitHubActionsDeployRole"
POLICY_NAME="AlphaRadarDeployPolicy"
OIDC_URL="https://token.actions.githubusercontent.com"
OIDC_PROVIDER_ARN="arn:aws:iam::${ACCOUNT_ID}:oidc-provider/token.actions.githubusercontent.com"
EXPECTED_SUBJECT="repo:AkmalAhmed001/alpha-radardec:ref:refs/heads/main"
IMMUTABLE_SUBJECT="repo:AkmalAhmed001@183246976/alpha-radardec@1481642266:ref:refs/heads/main"

if ! command -v aws >/dev/null 2>&1; then
  echo "ERROR: AWS CLI is required. Run this script in AWS CloudShell or install AWS CLI v2." >&2
  exit 1
fi

CALLER_ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
if [[ "$CALLER_ACCOUNT" != "$ACCOUNT_ID" ]]; then
  echo "ERROR: AWS credentials are for account $CALLER_ACCOUNT, expected $ACCOUNT_ID." >&2
  exit 1
fi

# Ensure the provider exists; the provider is account-global, not regional.
if aws iam get-open-id-connect-provider \
    --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" >/dev/null 2>&1; then
  echo "GitHub OIDC provider already exists."
else
  aws iam create-open-id-connect-provider \
    --url "$OIDC_URL" \
    --client-id-list sts.amazonaws.com \
    --tags Key=Purpose,Value=AlphaRadarGitHubActions
  echo "Created GitHub OIDC provider."
fi

CLIENT_IDS="$(aws iam get-open-id-connect-provider \
  --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" \
  --query 'ClientIDList' --output text)"
if [[ " $CLIENT_IDS " != *" sts.amazonaws.com "* ]]; then
  aws iam add-client-id-to-open-id-connect-provider \
    --open-id-connect-provider-arn "$OIDC_PROVIDER_ARN" \
    --client-id sts.amazonaws.com
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/trust-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "TrustOnlyAlphaRadarMain",
      "Effect": "Allow",
      "Principal": {
        "Federated": "$OIDC_PROVIDER_ARN"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": [
            "$IMMUTABLE_SUBJECT",
            "$EXPECTED_SUBJECT"
          ]
        }
      }
    }
  ]
}
EOF

# The role only has permissions needed for the current deployment workflow.
# Regional infrastructure operations are restricted to ap-southeast-2. IAM
# mutation/pass-role is restricted to the single ECS task-execution role.
cat > "$TMP_DIR/permissions-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DeployOnlyInSydneyRegion",
      "Effect": "Allow",
      "Action": [
        "cloudformation:CreateChangeSet",
        "cloudformation:DeleteChangeSet",
        "cloudformation:DescribeChangeSet",
        "cloudformation:ExecuteChangeSet",
        "cloudformation:CreateStack",
        "cloudformation:UpdateStack",
        "cloudformation:DescribeStacks",
        "cloudformation:DescribeStackEvents",
        "cloudformation:DescribeStackResources",
        "cloudformation:ListStackResources",
        "cloudformation:ListChangeSets",
        "cloudformation:GetTemplate",
        "cloudformation:GetTemplateSummary",
        "cloudformation:ValidateTemplate",

        "ec2:CreateVpc",
        "ec2:DeleteVpc",
        "ec2:ModifyVpcAttribute",
        "ec2:CreateInternetGateway",
        "ec2:DeleteInternetGateway",
        "ec2:AttachInternetGateway",
        "ec2:DetachInternetGateway",
        "ec2:CreateSubnet",
        "ec2:DeleteSubnet",
        "ec2:ModifySubnetAttribute",
        "ec2:CreateRouteTable",
        "ec2:DeleteRouteTable",
        "ec2:CreateRoute",
        "ec2:DeleteRoute",
        "ec2:ReplaceRoute",
        "ec2:AssociateRouteTable",
        "ec2:DisassociateRouteTable",
        "ec2:CreateSecurityGroup",
        "ec2:DeleteSecurityGroup",
        "ec2:AuthorizeSecurityGroupIngress",
        "ec2:AuthorizeSecurityGroupEgress",
        "ec2:RevokeSecurityGroupIngress",
        "ec2:RevokeSecurityGroupEgress",
        "ec2:CreateTags",
        "ec2:DeleteTags",
        "ec2:Describe*",
        "ec2:Get*",

        "rds:CreateDBInstance",
        "rds:DeleteDBInstance",
        "rds:ModifyDBInstance",
        "rds:CreateDBSubnetGroup",
        "rds:DeleteDBSubnetGroup",
        "rds:ModifyDBSubnetGroup",
        "rds:CreateDBSnapshot",
        "rds:DeleteDBSnapshot",
        "rds:Describe*",
        "rds:AddTagsToResource",
        "rds:RemoveTagsFromResource",
        "rds:ListTagsForResource",

        "secretsmanager:CreateSecret",
        "secretsmanager:DeleteSecret",
        "secretsmanager:DescribeSecret",
        "secretsmanager:GetSecretValue",
        "secretsmanager:PutSecretValue",
        "secretsmanager:UpdateSecret",
        "secretsmanager:TagResource",
        "secretsmanager:UntagResource",
        "secretsmanager:ListSecretVersionIds",
        "secretsmanager:GetRandomPassword",

        "ecr:CreateRepository",
        "ecr:DeleteRepository",
        "ecr:DescribeRepositories",
        "ecr:DescribeImages",
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage",
        "ecr:PutLifecyclePolicy",
        "ecr:GetLifecyclePolicy",
        "ecr:StartImageScan",
        "ecr:TagResource",
        "ecr:UntagResource",
        "ecr:ListTagsForResource",

        "logs:CreateLogGroup",
        "logs:DeleteLogGroup",
        "logs:DescribeLogGroups",
        "logs:PutRetentionPolicy",
        "logs:TagResource",
        "logs:UntagResource",
        "logs:ListTagsForResource",

        "elasticloadbalancing:CreateLoadBalancer",
        "elasticloadbalancing:DeleteLoadBalancer",
        "elasticloadbalancing:ModifyLoadBalancerAttributes",
        "elasticloadbalancing:SetSecurityGroups",
        "elasticloadbalancing:SetSubnets",
        "elasticloadbalancing:CreateTargetGroup",
        "elasticloadbalancing:DeleteTargetGroup",
        "elasticloadbalancing:ModifyTargetGroup",
        "elasticloadbalancing:ModifyTargetGroupAttributes",
        "elasticloadbalancing:CreateListener",
        "elasticloadbalancing:DeleteListener",
        "elasticloadbalancing:ModifyListener",
        "elasticloadbalancing:Describe*",
        "elasticloadbalancing:AddTags",
        "elasticloadbalancing:RemoveTags",

        "ecs:CreateCluster",
        "ecs:DeleteCluster",
        "ecs:DescribeClusters",
        "ecs:ListClusters",
        "ecs:CreateService",
        "ecs:DeleteService",
        "ecs:UpdateService",
        "ecs:DescribeServices",
        "ecs:ListServices",
        "ecs:RegisterTaskDefinition",
        "ecs:DeregisterTaskDefinition",
        "ecs:DescribeTaskDefinition",
        "ecs:ListTaskDefinitions",
        "ecs:ListTaskDefinitionFamilies",
        "ecs:TagResource",
        "ecs:UntagResource",
        "ecs:ListTagsForResource"
      ],
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "aws:RequestedRegion": "$REGION"
        }
      }
    },
    {
      "Sid": "ManageOnlyAlphaRadarTaskExecutionRole",
      "Effect": "Allow",
      "Action": [
        "iam:CreateRole",
        "iam:DeleteRole",
        "iam:GetRole",
        "iam:UpdateRole",
        "iam:UpdateAssumeRolePolicy",
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:GetRolePolicy",
        "iam:ListRolePolicies",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:ListAttachedRolePolicies",
        "iam:TagRole",
        "iam:UntagRole"
      ],
      "Resource": "arn:aws:iam::$ACCOUNT_ID:role/alpha-radar-*-task-execution"
    },
    {
      "Sid": "PassOnlyTaskExecutionRoleToECS",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::$ACCOUNT_ID:role/alpha-radar-*-task-execution",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "ecs-tasks.amazonaws.com"
        }
      }
    },
    {
      "Sid": "CreateOnlyRequiredServiceLinkedRoles",
      "Effect": "Allow",
      "Action": "iam:CreateServiceLinkedRole",
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "iam:AWSServiceName": [
            "ecs.amazonaws.com",
            "elasticloadbalancing.amazonaws.com",
            "rds.amazonaws.com"
          ]
        }
      }
    }
  ]
}
EOF

if aws iam get-role --role-name "$ROLE_NAME" >/dev/null 2>&1; then
  ATTACHED="$(aws iam list-attached-role-policies --role-name "$ROLE_NAME" --query 'AttachedPolicies[].PolicyArn' --output text)"
  INLINE="$(aws iam list-role-policies --role-name "$ROLE_NAME" --query 'PolicyNames[]' --output text)"
  if [[ -n "$ATTACHED" && "$ATTACHED" != "None" ]]; then
    echo "ERROR: $ROLE_NAME already has managed policies attached. Inspect them before reusing this role; no role policy was changed." >&2
    exit 2
  fi
  if [[ -n "$INLINE" && "$INLINE" != "None" && "$INLINE" != "$POLICY_NAME" ]]; then
    echo "ERROR: $ROLE_NAME already has an unexpected inline policy ($INLINE). Inspect it before reusing this role." >&2
    exit 2
  fi
  aws iam update-assume-role-policy \
    --role-name "$ROLE_NAME" \
    --policy-document "file://$TMP_DIR/trust-policy.json"
else
  aws iam create-role \
    --role-name "$ROLE_NAME" \
    --description "GitHub Actions OIDC deploy role for Alpha Radar in ap-southeast-2" \
    --max-session-duration 3600 \
    --assume-role-policy-document "file://$TMP_DIR/trust-policy.json" \
    --tags Key=Purpose,Value=AlphaRadarDeployment
fi

aws iam put-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-name "$POLICY_NAME" \
  --policy-document "file://$TMP_DIR/permissions-policy.json"

echo
echo "GitHub OIDC provider: $OIDC_PROVIDER_ARN"
echo "Role name: $ROLE_NAME"
echo "Role ARN (set as GitHub Actions variable AWS_ROLE_ARN): arn:aws:iam::$ACCOUNT_ID:role/$ROLE_NAME"
echo "AWS_REGION: $REGION"
echo
echo "NOTE: This policy supports the default ALB HTTP setup. If you configure the optional custom Route 53 domain, add a Route 53 permission scoped to that hosted zone."
