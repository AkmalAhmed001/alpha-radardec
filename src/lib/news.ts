import axios from 'axios';
import Parser from 'rss-parser';

const parser = new Parser();

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/121.0'
];

const LONG_KEYWORDS = [
  "available on binance alpha", "will launch", "listing",
  "secures", "raises", "partnership", "integration",
  "token movement detected", "significant"
];

const SHORT_KEYWORDS = [
  "suspend", "network transactions", "upgrade scheduled",
  "maintenance", "halt", "pause", "delay", "investigation"
];

let cachedNews: any[] = [];
let lastFetch = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Background refresh fetcher
 */
export async function refreshBinanceNewsCache(): Promise<any[]> {
  try {
    const randomUserAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    const response = await axios.get('https://www.binance.com/en/support/announcement', {
      headers: {
        'User-Agent': randomUserAgent
      },
      timeout: 10000
    });
    const htmlText = response.data;

    // Structural Fallback: If RSS fails or structure shifts, use direct regex parsing 
    // to cleanly pluck announcement strings out of the page layout safely
    const titleRegex = /"title":"([^"]+)"/g;
    const freshHeadlines: any[] = [];
    let match;

    while ((match = titleRegex.exec(htmlText)) !== null) {
      const headline = match[1];
      const lowerHeadline = headline.toLowerCase();
      if (
        lowerHeadline.includes('list') || 
        lowerHeadline.includes('incorporate') || 
        lowerHeadline.includes('trading') ||
        lowerHeadline.includes('launchpool') ||
        lowerHeadline.includes('megadrop') ||
        lowerHeadline.includes('support')
      ) {
        freshHeadlines.push({
          title: headline,
          link: 'https://www.binance.com/en/support/announcement',
          pubDate: new Date().toISOString(),
          content: headline
        });
      }
    }

    if (freshHeadlines.length === 0) {
      try {
        console.log("[NEWS] Empty headlines. Trying CoinDesk RSS fallback...");
        const feed = await parser.parseURL('https://www.coindesk.com/arc/outboundfeeds/rss/');
        const rssItems = feed.items.map(item => ({
          title: item.title || '',
          link: item.link || '',
          pubDate: item.pubDate || new Date().toISOString(),
          content: item.contentSnippet || item.content || ''
        }));
        if (rssItems.length > 0) {
          return rssItems;
        }
      } catch (e: any) {
        console.warn("[NEWS FALLBACK] CoinDesk RSS backup also failed:", e.message);
      }

      // Safe system default if network layer gets entirely obfuscated
      return [{
        title: "SYSTEM: General Market Regime Volatility Active. No immediate listing structural blocks detected.",
        link: "#",
        pubDate: new Date().toISOString(),
        content: "System check"
      }];
    }

    return freshHeadlines;
  } catch (error) {
    console.warn("[NEWS FALLBACK] Web scraper blocked or timed out. Reverting to CoinDesk RSS...");
    try {
      const feed = await parser.parseURL('https://www.coindesk.com/arc/outboundfeeds/rss/');
      const rssItems = feed.items.map(item => ({
        title: item.title || '',
        link: item.link || '',
        pubDate: item.pubDate || new Date().toISOString(),
        content: item.contentSnippet || item.content || ''
      }));
      if (rssItems.length > 0) {
        console.log(`[NEWS FALLBACK] Successfully loaded ${rssItems.length} news items from CoinDesk RSS.`);
        return rssItems;
      }
    } catch (rssError: any) {
      console.warn("[NEWS FALLBACK] CoinDesk RSS failure:", rssError.message);
    }

    return [{
      title: "SAFE_MODE: Parsing offline. Math engine rules enforcing asset gates.",
      link: "#",
      pubDate: new Date().toISOString(),
      content: "Offline mode"
    }];
  }
}

/**
 * Background loop to keep news updated
 */
async function startNewsBackgroundLoader() {
  const runRefresh = async () => {
    try {
      cachedNews = await refreshBinanceNewsCache();
      lastFetch = Date.now();
      console.log(`[NEWS] Background refresh successful. ${cachedNews.length} items.`);
    } catch (error) {
      console.warn('[NEWS] Background refresh failed:', error);
    }
  };

  // Initial fetch
  await runRefresh();
  
  setInterval(runRefresh, CACHE_TTL);
}

// Start immediately
startNewsBackgroundLoader();

export async function fetchBinanceNews(): Promise<any[]> {
  return cachedNews;
}

export function getNewsHealth(): boolean {
  return cachedNews.length > 0 && Date.now() - lastFetch < 10 * 60 * 1000;
}

export function classifyNewsForSymbol(symbol: string, news: any[]): string {
  const base = symbol.replace("USDT", "").toLowerCase();
  for (const item of news) {
    const title = (item.title || "").toLowerCase();
    if (!title.includes(base)) continue;
    
    if (LONG_KEYWORDS.some(k => title.includes(k))) return "LONG";
    if (SHORT_KEYWORDS.some(k => title.includes(k))) return "SHORT";
  }
  return "";
}
