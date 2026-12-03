/**
 * Signal Processing Module for Trading
 * Advanced filtering and decomposition techniques
 */

/**
 * Kalman Filter for state estimation
 * Provides optimal estimate of true value given noisy measurements
 */
export interface KalmanState {
  estimate: number;
  errorCovariance: number;
  kalmanGain: number;
}

export class KalmanFilter {
  private estimate: number;
  private errorCovariance: number;
  private processNoise: number;
  private measurementNoise: number;

  constructor(
    initialEstimate: number,
    processNoise: number = 0.001,
    measurementNoise: number = 0.1
  ) {
    this.estimate = initialEstimate;
    this.errorCovariance = 1.0;
    this.processNoise = processNoise;
    this.measurementNoise = measurementNoise;
  }

  /**
   * Update filter with new measurement
   */
  update(measurement: number): number {
    // Prediction step
    const predictedEstimate = this.estimate;
    const predictedError = this.errorCovariance + this.processNoise;

    // Update step
    const kalmanGain = predictedError / (predictedError + this.measurementNoise);
    this.estimate = predictedEstimate + kalmanGain * (measurement - predictedEstimate);
    this.errorCovariance = (1 - kalmanGain) * predictedError;

    return this.estimate;
  }

  /**
   * Process entire time series
   */
  filter(measurements: number[]): number[] {
    const result: number[] = [];
    for (const measurement of measurements) {
      result.push(this.update(measurement));
    }
    return result;
  }

  /**
   * Reset filter state
   */
  reset(initialValue?: number): void {
    if (initialValue !== undefined) {
      this.estimate = initialValue;
    }
    this.errorCovariance = 1.0;
  }
}

/**
 * Super Smoother Filter (Ehlers)
 * Zero-lag low-pass filter with excellent noise reduction
 */
export function calculateSuperSmoother(data: number[], period: number = 10): number[] {
  const result: number[] = [];
  
  if (data.length < period + 2) {
    return data.map(() => NaN);
  }

  // Coefficients for maximum flatness
  const a0 = Math.exp(-Math.PI * Math.sqrt(2) / period);
  const b0 = 2 * a0;
  const b1 = -a0 * a0;
  const c0 = (1 - b0 - b1) / 2;
  const c1 = 2 * c0;
  const c2 = c0;

  // Seed with observed values. NaN seeds poison this recursive filter.
  result.push(data[0], data[1]);

  for (let i = 2; i < data.length; i++) {
    const smoothed = c0 * data[i] + c1 * data[i - 1] + c2 * data[i - 2] 
                   + b0 * result[i - 1] + b1 * result[i - 2];
    result.push(smoothed);
  }

  return result;
}

/**
 * Fisher Transform
 * Converts price to Gaussian distribution for clearer signal detection
 */
export function calculateFisherTransform(prices: number[], period: number = 10): { fisher: number[], trigger: number[] } {
  const fisher: number[] = [];
  const trigger: number[] = [];

  if (prices.length < period + 1) {
    return { fisher: prices.map(() => NaN), trigger: prices.map(() => NaN) };
  }

  for (let i = 0; i < prices.length; i++) {
    if (i < period) {
      fisher.push(NaN);
      trigger.push(NaN);
      continue;
    }

    // Find highest high and lowest low over period
    const slice = prices.slice(i - period + 1, i + 1);
    const highest = Math.max(...slice);
    const lowest = Math.min(...slice);
    
    // Normalize price to range [-1, 1]
    const range = highest - lowest;
    if (range === 0) {
      fisher.push(0);
      trigger.push(fisher[i - 1] || 0);
      continue;
    }
    
    const normalizedPrice = 2 * ((prices[i] - lowest) / range) - 1;
    
    // Clamp to avoid domain errors
    const clamped = Math.max(-0.999, Math.min(0.999, normalizedPrice));
    
    // Fisher transform
    const fisherValue = 0.5 * Math.log((1 + clamped) / (1 - clamped));
    fisher.push(fisherValue);
    
    // Trigger line (previous fisher value)
    trigger.push(fisher[i - 1] || fisherValue);
  }

  return { fisher, trigger };
}

/**
 * Hilbert Transform for instantaneous phase and amplitude
 * Used for cycle detection and analytic signal construction
 */
export function hilbertTransform(data: number[]): { 
  real: number[]; 
  imaginary: number[]; 
  amplitude: number[]; 
  phase: number[];
} {
  const n = data.length;
  const real = [...data];
  const imaginary: number[] = [];
  const amplitude: number[] = [];
  const phase: number[] = [];

  // Simple Hilbert transform approximation using FIR filter
  // Coefficients for 6-tap Hilbert transformer
  const h = [0.6366, 0.6366, 0, -0.6366, -0.6366, 0]; // Approximation

  for (let i = 0; i < n; i++) {
    let imag = 0;
    for (let j = 0; j < h.length; j++) {
      const idx = i - Math.floor(h.length / 2) + j;
      if (idx >= 0 && idx < n) {
        imag += h[j] * data[idx];
      }
    }
    imaginary.push(imag);

    // Amplitude (envelope)
    amplitude.push(Math.sqrt(real[i] ** 2 + imag ** 2));

    // Instantaneous phase
    phase.push(Math.atan2(imag, real[i]));
  }

  return { real, imaginary, amplitude, phase };
}

/**
 * Wavelet Denoising using Discrete Wavelet Transform (DWT)
 * Simplified implementation using Haar wavelet
 */
export function denoiseWavelet(data: number[], level: number = 3, thresholdType: 'soft' | 'hard' = 'soft'): number[] {
  const n = data.length;
  if (n < Math.pow(2, level)) {
    throw new Error('Data too short for specified decomposition level');
  }

  // Pad to power of 2
  const paddedLength = Math.pow(2, Math.ceil(Math.log2(n)));
  const padded = [...data, ...Array(paddedLength - n).fill(data[n - 1])];

  // Decomposition
  let coefficients = [...padded];
  for (let l = 0; l < level; l++) {
    coefficients = dwtHaar(coefficients);
  }

  // Thresholding
  const detailCoeffs = coefficients.slice(Math.pow(2, level - level));
  const threshold = calculateUniversalThreshold(detailCoeffs);

  for (let i = Math.pow(2, level - level); i < coefficients.length; i++) {
    if (thresholdType === 'soft') {
      coefficients[i] = softThreshold(coefficients[i], threshold);
    } else {
      coefficients[i] = hardThreshold(coefficients[i], threshold);
    }
  }

  // Reconstruction
  for (let l = 0; l < level; l++) {
    coefficients = idwtHaar(coefficients);
  }

  // Remove padding
  return coefficients.slice(0, n);
}

function dwtHaar(data: number[]): number[] {
  const n = data.length;
  const result = new Array(n);
  const half = n / 2;

  for (let i = 0; i < half; i++) {
    result[i] = (data[2 * i] + data[2 * i + 1]) / Math.sqrt(2); // Approximation
    result[half + i] = (data[2 * i] - data[2 * i + 1]) / Math.sqrt(2); // Detail
  }

  return result;
}

function idwtHaar(data: number[]): number[] {
  const n = data.length;
  const result = new Array(n);
  const half = n / 2;

  for (let i = 0; i < half; i++) {
    result[2 * i] = (data[i] + data[half + i]) / Math.sqrt(2);
    result[2 * i + 1] = (data[i] - data[half + i]) / Math.sqrt(2);
  }

  return result;
}

function calculateUniversalThreshold(coefficients: number[]): number {
  const n = coefficients.length;
  const median = coefficients.sort((a, b) => a - b)[Math.floor(n / 2)];
  const mad = coefficients.map(c => Math.abs(c - median)).sort((a, b) => a - b)[Math.floor(n / 2)];
  const sigma = mad / 0.6745; // MAD estimator
  return sigma * Math.sqrt(2 * Math.log(n));
}

function softThreshold(x: number, threshold: number): number {
  if (x > threshold) return x - threshold;
  if (x < -threshold) return x + threshold;
  return 0;
}

function hardThreshold(x: number, threshold: number): number {
  return Math.abs(x) > threshold ? x : 0;
}

/**
 * Cycle Detection using Fourier Transform
 * Identifies dominant periodicities in price data
 */
export interface DetectedCycle {
  period: number;
  amplitude: number;
  phase: number;
  strength: number;
}

export function detectCycles(data: number[], sampleRate: number = 1): DetectedCycle[] {
  const n = data.length;
  if (n < 4) return [];

  // Remove mean
  const mean = data.reduce((a, b) => a + b, 0) / n;
  const centered = data.map(x => x - mean);

  // Simple DFT (for production, use FFT)
  const frequencies: { freq: number; amplitude: number; phase: number }[] = [];
  const maxFreq = Math.floor(n / 2);

  for (let k = 1; k <= maxFreq; k++) {
    let real = 0;
    let imag = 0;

    for (let t = 0; t < n; t++) {
      const angle = (2 * Math.PI * k * t) / n;
      real += centered[t] * Math.cos(angle);
      imag -= centered[t] * Math.sin(angle);
    }

    const amplitude = Math.sqrt(real * real + imag * imag) / n;
    const phase = Math.atan2(imag, real);

    frequencies.push({ freq: k / n, amplitude, phase });
  }

  // Sort by amplitude and extract significant cycles
  frequencies.sort((a, b) => b.amplitude - a.amplitude);

  const totalPower = frequencies.reduce((sum, f) => sum + f.amplitude ** 2, 0);
  const cycles: DetectedCycle[] = [];

  for (const f of frequencies.slice(0, 5)) { // Top 5 cycles
    if (f.amplitude > 0) {
      const period = sampleRate / f.freq;
      const strength = (f.amplitude ** 2) / totalPower;
      
      if (strength > 0.05) { // Only include if > 5% of total power
        cycles.push({
          period: isFinite(period) ? period : Infinity,
          amplitude: f.amplitude,
          phase: f.phase,
          strength
        });
      }
    }
  }

  return cycles;
}

/**
 * Bandpass Filter (Ehlers)
 * Isolates specific frequency components
 */
export function calculateBandpassFilter(
  data: number[], 
  centerPeriod: number, 
  bandwidth: number = 0.5
): number[] {
  const result: number[] = [];
  
  if (data.length < 10) {
    return data.map(() => NaN);
  }

  // Calculate filter coefficients
  const alpha = 1 / Math.cos(2 * Math.PI / centerPeriod);
  const beta = alpha + Math.sqrt(alpha * alpha - 1);
  
  const gamma = 1 - Math.cos(2 * Math.PI / (centerPeriod * bandwidth));
  const delta = gamma / (alpha * beta);

  // Initialize
  result.push(0, 0, 0, 0);

  for (let i = 4; i < data.length; i++) {
    const filtered = delta * (data[i] - data[i - 2]) / 2
                   + (1 - gamma) * result[i - 1]
                   + gamma * result[i - 2]
                   - delta * result[i - 3]
                   + (delta - 1) * result[i - 4];
    result.push(filtered);
  }

  return result;
}

/**
 * Momentum Indicator with Signal Processing
 * Smoothed momentum using Ehlers techniques
 */
export function calculateSmoothedMomentum(prices: number[], period: number = 14): number[] {
  // First calculate raw momentum
  const rawMomentum: number[] = [];
  for (let i = 0; i < prices.length; i++) {
    if (i < period) {
      rawMomentum.push(0);
    } else {
      rawMomentum.push(prices[i] - prices[i - period]);
    }
  }

  // Apply Super Smoother
  return calculateSuperSmoother(rawMomentum, Math.round(period / 2));
}
