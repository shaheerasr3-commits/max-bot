import 'dotenv/config';
import { Client, GatewayIntentBits, EmbedBuilder } from 'discord.js';
import Parser from 'rss-parser';
import fetch from 'node-fetch';
import cron from 'node-cron';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import fs from 'fs';
import path from 'path';

const token = process.env.DISCORD_TOKEN;
const channelId = process.env.ANNOUNCE_CHANNEL_ID;
const feedUrl = process.env.MONITOR_FEED;
const pollCron = process.env.POLL_CRON || '*/5 * * * *';
const tutorialLink = process.env.TUTORIAL_LINK || 'https://discord.com/developers/applications';

if (!token || !channelId || !feedUrl) {
  console.error('Please set DISCORD_TOKEN, ANNOUNCE_CHANNEL_ID, and MONITOR_FEED in .env');
  process.exit(1);
}

// Setup lowdb to persist announced item IDs
const dbFile = path.join(process.cwd(), 'db.json');
if (!fs.existsSync(dbFile)) fs.writeFileSync(dbFile, JSON.stringify({ announced: [] }, null, 2));
const adapter = new JSONFile(dbFile);
const db = new Low(adapter);

await db.read();
db.data ||= { announced: [] };

// Discord client
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages]
});

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}. Starting monitor: ${feedUrl}`);
  startMonitor();
});

async function startMonitor() {
  // run first check immediately
  await checkFeed();

  // schedule
  cron.schedule(pollCron, async () => {
    try {
      await checkFeed();
    } catch (err) {
      console.error('Error during scheduled check:', err);
    }
  });
}

async function checkFeed() {
  console.log(`[${new Date().toISOString()}] Checking feed: ${feedUrl}`);
  const parser = new Parser();
  let items = [];

  try {
    // try RSS parse
    const rss = await parser.parseURL(feedUrl);
    items = rss.items || [];
  } catch (err) {
    // fallback: try fetch JSON
    try {
      const res = await fetch(feedUrl, { timeout: 10000 });
      const j = await res.json();
      // attempt to normalize common shapes
      if (Array.isArray(j.items)) items = j.items;
      else if (Array.isArray(j)) items = j;
      else if (j.feed && Array.isArray(j.feed)) items = j.feed;
      else items = [];
    } catch (err2) {
      console.error('Failed to parse feed as RSS or JSON:', err, err2);
      return;
    }
  }

  // sort by date ascending so older unannounced items go first
  items.sort((a, b) => {
    const da = new Date(a.isoDate || a.pubDate || a.published || 0).getTime();
    const db = new Date(b.isoDate || b.pubDate || b.published || 0).getTime();
    return da - db;
  });

  for (const item of items) {
    const id = item.guid || item.id || item.link || (item.title && item.title.slice(0, 200));
    if (!id) continue;
    await db.read();
    if (db.data.announced.includes(id)) continue;

    // First time seeing this item — post announcement
    const channel = await client.channels.fetch(channelId).catch(e => null);
    if (!channel) {
      console.error('Could not fetch announce channel; check ANNOUNCE_CHANNEL_ID.');
      return;
    }

    const title = item.title || 'New announcement';
    const link = item.link || item.url || feedUrl;
    const summary = (item.contentSnippet || item.content || item.summary || '').slice(0, 600);

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setURL(link)
      .setDescription(summary || 'Click the link to read more.')
      .addFields(
        { name: 'Create a bot / Developer Portal', value: 'https://discord.com/developers/applications' },
        { name: 'How to create a bot (tutorial)', value: tutorialLink }
      )
      .setTimestamp(new Date());

    await channel.send({ content: `📢 New Discord service/announcement detected — here’s how to create a bot for it:`, embeds: [embed] })
      .catch(err => console.error('Failed to send announce message:', err));

    // mark announced
    db.data.announced.push(id);
    await db.write();
    console.log('Announced:', title);
  }
}

client.login(token);
