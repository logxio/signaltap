import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events, GatewayIntentBits, MessageFlags, type MessageCreateOptions } from 'discord.js';
import { coinIn, signalFrom } from './intent';
import type { Coin, Receipt, Signal } from './types';

type Control = 'cancel' | 'sell' | 'audit';
export class DiscordAdapter {
  status = 'setup_required';
  private client?: Client;
  private readonly channelId = process.env.DISCORD_CHANNEL_ID;
  private operatorId = process.env.DISCORD_OPERATOR_ID;
  private actions = new Map<string, { coin?: Coin; orderId?: number; expires: number; receipt: Receipt; used: Set<Control> }>();
  constructor(private onSignal: (signal: Signal) => void, private onAction: (action: 'cancel' | 'sell', coin: Coin, orderId?: number) => string, private audit: (event: string, data: unknown) => void) {}

  async start() {
    const token = process.env.DISCORD_BOT_TOKEN;
    if (!token || !this.channelId) return;
    this.status = 'connecting';
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
    this.client.once(Events.ClientReady, async client => {
      this.status = 'connected';
      this.audit('discord.connected', {});
      if (!this.operatorId) {
        try {
          const owner = (await client.application.fetch()).owner;
          if (owner && 'username' in owner) this.operatorId = owner.id;
        } catch { this.audit('discord.owner_error', { error: 'Discord application owner lookup failed.' }); }
      }
    });
    this.client.on(Events.Error, () => { this.status = 'error'; this.audit('discord.error', { error: 'Discord Gateway connection error.' }); });
    this.client.on(Events.ShardDisconnect, () => { this.status = 'disconnected'; });
    this.client.on(Events.ShardResume, () => { this.status = 'connected'; });
    this.client.on(Events.MessageCreate, message => {
      if (message.author.bot || message.channelId !== this.channelId || !coinIn(message.content)) return;
      this.onSignal(signalFrom(message.content, message.author.displayName, 'name' in message.channel ? message.channel.name : 'Alpha', 'discord', message.id));
    });
    this.client.on(Events.InteractionCreate, async interaction => {
      if (!interaction.isButton() || !interaction.customId.startsWith('st:')) return;
      const respond = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      try {
        if (interaction.channelId !== this.channelId || interaction.user.id !== this.operatorId) {
          await respond('These controls belong to the configured operator.'); return;
        }
        const [, action, token] = interaction.customId.split(':');
        const target = this.actions.get(token);
        if (!target || target.expires <= Date.now()) { await respond('This control expired.'); return; }
        if (action === 'audit') {
          const rows = target.receipt.orders.map(o => `${o.symbol} ${o.status} · order ${o.orderId ?? 'unavailable'}${o.error ? ` · ${o.error}` : ''}`);
          await respond([`Receipt ${target.receipt.id}`, `Result ${target.receipt.status}`, ...rows].join('\n').slice(0, 1950)); return;
        }
        if (!target.coin || (action !== 'cancel' && action !== 'sell') || (action === 'cancel' && target.orderId === undefined)) return;
        if (target.used.has(action)) { await respond('This control was already used.'); return; }
        target.used.add(action);
        const id = this.onAction(action, target.coin, action === 'cancel' ? target.orderId : undefined);
        this.audit('discord.button', { action, requestId: id });
        await respond('Open Drafts in SignalTap and tap to review this request.');
      } catch { this.audit('discord.button_error', { error: 'Discord control could not be completed.' }); }
    });
    try { await this.client.login(token); }
    catch { this.status = 'error'; this.audit('discord.login_error', { error: 'Discord Gateway login failed. Check the token and Message Content Intent.' }); }
  }

  async postReceipt(signal: Signal | undefined, text: string | undefined, receipt: Receipt): Promise<Receipt['discord']> {
    if (!this.client || !this.channelId) return { status: 'setup_required' };
    try {
      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel?.isSendable()) throw new Error('Discord channel cannot receive messages.');
      const orders = receipt.orders.map(o => `${o.symbol} · ${o.status} · #${o.orderId ?? 'pending'}${o.avgFillPrice ? ` · avg $${o.avgFillPrice}` : ''}${o.error ? `\n${o.error}` : ''}`);
      const embed = new EmbedBuilder().setTitle('SignalTap | Binance Spot Testnet').setColor(0x87bcb1).setTimestamp()
        .setDescription((orders.join('\n') || receipt.error || 'Reply confirmed').slice(0, 4000))
        .addFields({ name: 'Result', value: receipt.status, inline: true }, { name: 'Confirmation', value: 'Single-use tap', inline: true }, { name: 'Audit ID', value: receipt.id });
      const resting = receipt.orders.find(o => o.status === 'NEW' || o.status === 'PARTIALLY_FILLED');
      const coin = resting?.coin ?? receipt.orders[0]?.coin ?? signal?.coin;
      for (const [id, action] of this.actions) if (action.expires <= Date.now()) this.actions.delete(id);
      const token = crypto.randomUUID();
      const button = (action: Control, label: string, disabled = false) => new ButtonBuilder()
        .setCustomId(`st:${action}:${token}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        button('cancel', 'Cancel Order', resting?.orderId === undefined),
        button('sell', 'Sell 50%', !coin),
        button('audit', 'Audit Log'),
      );
      const payload: MessageCreateOptions = {
        content: text?.slice(0, 1800), embeds: [embed], components: [row],
        allowedMentions: { parse: [], repliedUser: false },
        ...(signal?.source === 'discord' && signal.messageId ? { reply: { messageReference: signal.messageId, failIfNotExists: false } } : {}),
      };
      const sent = await channel.send(payload);
      this.actions.set(token, { coin, orderId: resting?.orderId, receipt, expires: Date.now() + 600000, used: new Set() });
      return { status: 'sent', messageId: sent.id, url: sent.url };
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      return { status: 'error', error: typeof code === 'number' ? `Discord API error ${code}.` : 'Discord could not confirm receipt delivery.' };
    }
  }
}
