export const TRADING_CONFIG = {
  mode: 'paper', // 'paper' | 'live' - DEFAULT TO PAPER FOR SAFETY
  liveEnabled: false, // Disabled by default for safety

  marginPerTrade: 10,
  leverage: 10,
  maxActiveTrades: 10,

  // 🎯 STRICT QUALITY ENFORCEMENT RESTORED
  minEntryQuality: 60,
  allowLongs: true,

  stopLossPercent: 3.0,

  killSwitch: {
    enabled: true,
    maxDailyLoss: 7.5,
  },
};
