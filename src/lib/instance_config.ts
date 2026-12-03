/**
 * Instance Configuration Loader
 * Loads instance-specific parameters from environment variables
 * Used for Railway.app multi-instance deployment
 */

import { overrideConfig, CONFIG } from './engine';

export function loadInstanceConfig(): void {
  const minVolumeMult = Number(process.env.MIN_VOLUME_MULT);
  const minVCI = Number(process.env.MIN_VCI);
  const minRSIShort = Number(process.env.MIN_RSI_SHORT);
  const minVWAPDist = Number(process.env.MIN_VWAP_DIST);
  const scoreThreshold = Number(process.env.SCORE_THRESHOLD);
  const atrMultSL = Number(process.env.ATR_MULT_SL);
  const atrMultTP1 = Number(process.env.ATR_MULT_TP1);
  const atrMultTP2 = Number(process.env.ATR_MULT_TP2);
  const atrMultTP3 = Number(process.env.ATR_MULT_TP3);

  // Only override if environment variables are set
  const customConfig: Partial<typeof CONFIG> = {};
  
  if (!isNaN(minVolumeMult)) customConfig.MIN_VOLUME_MULT = minVolumeMult;
  if (!isNaN(minVCI)) customConfig.MIN_VCI = minVCI;
  if (!isNaN(minRSIShort)) customConfig.MIN_RSI_SHORT = minRSIShort;
  if (!isNaN(minVWAPDist)) customConfig.MIN_VWAP_DIST = minVWAPDist;
  if (!isNaN(scoreThreshold)) customConfig.SCORE_THRESHOLD = scoreThreshold;
  if (!isNaN(atrMultSL)) customConfig.ATR_MULT_SL = atrMultSL;
  if (!isNaN(atrMultTP1)) customConfig.ATR_MULT_TP1 = atrMultTP1;
  if (!isNaN(atrMultTP2)) customConfig.ATR_MULT_TP2 = atrMultTP2;
  if (!isNaN(atrMultTP3)) customConfig.ATR_MULT_TP3 = atrMultTP3;

  if (Object.keys(customConfig).length > 0) {
    overrideConfig(customConfig);
    console.log(`[INSTANCE] Loaded configuration for ${process.env.INSTANCE_NAME || 'default'}:`, customConfig);
  }
}

export function getInstanceInfo(): { id: string; name: string } {
  return {
    id: process.env.INSTANCE_ID || 'default',
    name: process.env.INSTANCE_NAME || 'Default Instance'
  };
}