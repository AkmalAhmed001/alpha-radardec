/**
 * Production Configuration
 * Environment-aware configuration management
 */

import { RiskLimits } from '../lib/risk/risk_manager';
import { BacktestConfig } from '../lib/backtest/backtester';
import { ExecutionConfig } from '../lib/engine/execution_engine';

export interface AppConfig {
  environment: 'development' | 'staging' | 'production';
  trading: {
    initialCapital: number;
    maxDrawdown: number;
    dailyLossLimit: number;
    positionSizeLimit: number;
  };
  risk: RiskLimits;
  backtest: BacktestConfig;
  execution: ExecutionConfig;
  monitoring: {
    enableLogging: boolean;
    logLevel: 'debug' | 'info' | 'warn' | 'error';
    enableMetrics: boolean;
    metricsPort: number;
  };
}

const defaultRiskLimits: RiskLimits = {
  maxPositionSize: 0.25,
  maxDailyLoss: 0.03,
  maxDrawdown: 0.10,
  maxLeverage: 2.0,
  varLimit: 0.05,
  concentrationLimit: 0.30
};

const defaultBacktestConfig: BacktestConfig = {
  initialCapital: 100000,
  commissionRate: 0.001,
  slippageModel: 'percentage',
  slippageValue: 0.0005,
  riskLimits: defaultRiskLimits
};

const defaultExecutionConfig: ExecutionConfig = {
  defaultSlippageTolerance: 0.001,
  maxOrderSize: 10000,
  minOrderSize: 1,
  orderTimeoutMs: 30000,
  retryAttempts: 3,
  retryDelayMs: 1000
};

export const developmentConfig: AppConfig = {
  environment: 'development',
  trading: {
    initialCapital: 100000,
    maxDrawdown: 0.15,
    dailyLossLimit: 0.05,
    positionSizeLimit: 0.30
  },
  risk: {
    ...defaultRiskLimits,
    maxPositionSize: 0.30,
    maxDailyLoss: 0.05,
    maxDrawdown: 0.15
  },
  backtest: defaultBacktestConfig,
  execution: {
    ...defaultExecutionConfig,
    defaultSlippageTolerance: 0.002
  },
  monitoring: {
    enableLogging: true,
    logLevel: 'debug',
    enableMetrics: true,
    metricsPort: 9090
  }
};

export const stagingConfig: AppConfig = {
  environment: 'staging',
  trading: {
    initialCapital: 100000,
    maxDrawdown: 0.12,
    dailyLossLimit: 0.04,
    positionSizeLimit: 0.25
  },
  risk: {
    ...defaultRiskLimits,
    maxPositionSize: 0.25,
    maxDailyLoss: 0.04,
    maxDrawdown: 0.12
  },
  backtest: defaultBacktestConfig,
  execution: defaultExecutionConfig,
  monitoring: {
    enableLogging: true,
    logLevel: 'info',
    enableMetrics: true,
    metricsPort: 9090
  }
};

export const productionConfig: AppConfig = {
  environment: 'production',
  trading: {
    initialCapital: 1000000,
    maxDrawdown: 0.10,
    dailyLossLimit: 0.03,
    positionSizeLimit: 0.20
  },
  risk: {
    ...defaultRiskLimits,
    maxPositionSize: 0.20,
    maxDailyLoss: 0.03,
    maxDrawdown: 0.10
  },
  backtest: {
    ...defaultBacktestConfig,
    initialCapital: 1000000
  },
  execution: {
    ...defaultExecutionConfig,
    defaultSlippageTolerance: 0.0005,
    maxOrderSize: 100000
  },
  monitoring: {
    enableLogging: true,
    logLevel: 'warn',
    enableMetrics: true,
    metricsPort: 9090
  }
};

export function getConfig(environment?: string): AppConfig {
  const env = environment || process.env.NODE_ENV || 'development';
  
  switch (env) {
    case 'production':
      return productionConfig;
    case 'staging':
      return stagingConfig;
    case 'development':
    default:
      return developmentConfig;
  }
}

export default getConfig();
