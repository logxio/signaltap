import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events, GatewayIntentBits } from 'discord.js';
import type { Coin, Receipt, Signal } from './types';
import { coinIn, signalFrom } from './intent';
export interface MessagingAdapter {
  status: string;
  start(): Promise<void>;
  receipt(signal: Signal | undefined, text: string | undefined, receipt: Receipt): Promise<Receipt['discord']>;
}
export class DiscordAdapter implements MessagingAdapter {
  status = 'setup_required';
  private client?: Client;
  private operatorId = process.env.DISCORD_OPERATOR_ID;
  private actions = new Map<string, { coin: Coin; orderId: number; expires: number }>();
  constructor(private onSignal: (signal: Signal) => void, private onAction: (action: 'cancel' | 'close', coin: Coin, orderId: number) => Promise<unknown>, private audit: (event: string, data: unknown) => void) {}
  async start() {
    if (!process.env.DISCORD_BOT_TOKEN || !process.env.DISCORD_CHANNEL_ID) return;
    this.status = 'connecting';
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
    this.client.once(Events.ClientReady, async client => {
      this.status = 'connected'; this.audit('discord.connected', { username: client.user.username });
      try { const app = await client.application.fetch(); this.operatorId ??= app.owner?.id; } catch (error) { this.audit('discord.owner_error', { error: String(error) }); }
    });
    this.client.on(Events.Error, error => { this.status = 'error'; this.audit('discord.error', { error: error.message }); });
    this.client.on(Events.ShardDisconnect, () => { this.status = 'disconnected'; });
    this.client.on(Events.MessageCreate, message => {
      if (message.author.bot || message.channelId !== process.env.DISCORD_CHANNEL_ID || !coinIn(message.content)) return;
      this.onSignal(signalFrom(message.content, message.author.displayName, 'name' in message.channel ? String(message.channel.name) : message.channelId, 'discord', message.id));
    });
    this.client.on(Events.InteractionCreate, async interaction => {
      if (!interaction.isButton() || !interaction.customId.startsWith('st:')) return;
      try {
        if (interaction.channelId !== process.env.DISCORD_CHANNEL_ID || !this.operatorId || interaction.user.id !== this.operatorId) { await interaction.reply({ content: 'Only the configured wallet operator can use these controls.', ephemeral: true }); return; }
        const [, action, token] = interaction.customId.split(':');
        const target = this.actions.get(token);
        if (!target || target.expires <= Date.now()) { await interaction.reply({ content: 'Control expired or already used. Open a new position confirmation.', ephemeral: true }); return; }
        this.actions.delete(token);
        await interaction.deferReply({ ephemeral: true });
        const result = await this.onAction(action === 'cancel' ? 'cancel' : 'close', target.coin, target.orderId);
        this.audit('discord.button', { action, result });
        await interaction.editReply({ content: JSON.stringify(result).slice(0, 1800), allowedMentions: { parse: [] } });
      } catch (error) {
        this.audit('discord.button_error', { error: String(error) });
        const content = `Action result: ${String(error).slice(0, 1500)}`;
        if (interaction.deferred) await interaction.editReply(content).catch(e => this.audit('discord.reply_error', { error: String(e) }));
        else await interaction.reply({ content, ephemeral: true }).catch(e => this.audit('discord.reply_error', { error: String(e) }));
      }
    });
    try { await this.client.login(process.env.DISCORD_BOT_TOKEN); } catch (error) { this.status = 'error'; this.audit('discord.login_error', { error: String(error) }); }
  }
  async receipt(signal: Signal | undefined, text: string | undefined, receipt: Receipt): Promise<Receipt['discord']> {
    if (!this.client?.isReady()) return { status: 'setup_required' };
    if (!signal?.messageId || signal.source !== 'discord') return { status: 'no_source_message' };
    try {
      const channel = await this.client.channels.fetch(process.env.DISCORD_CHANNEL_ID!);
      if (!channel?.isTextBased() || !('messages' in channel)) throw new Error('Alpha channel is unavailable.');
      const original = await channel.messages.fetch(signal.messageId);
      const embed = new EmbedBuilder().setTitle('SignalTap · Testnet receipt').setColor(0x87bcb1).setTimestamp().setDescription(receipt.orders.length ? receipt.orders.map(o => `${o.coin} · ${o.status}\nOrder ${o.orderId ?? 'unavailable'} · Avg ${o.averagePrice ?? 'unavailable'}${o.error ? `\n${o.error}` : ''}`).join('\n') : 'Reply confirmed').addFields({ name: 'Risk', value: 'CAP OK · physical confirmation checked' }, { name: 'Receipt', value: receipt.id });
      const components: ActionRowBuilder<ButtonBuilder>[] = [];
      const order = receipt.orders.find(o => o.orderId !== undefined && (o.status === 'filled' || o.status === 'resting'));
      if (order?.orderId !== undefined) {
        for (const [key, value] of this.actions) if (value.expires <= Date.now()) this.actions.delete(key);
        const cancelToken = crypto.randomUUID(), closeToken = crypto.randomUUID();
        this.actions.set(cancelToken, { coin: order.coin, orderId: order.orderId, expires: Date.now() + 600000 });
        this.actions.set(closeToken, { coin: order.coin, orderId: order.orderId, expires: Date.now() + 600000 });
        components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`st:cancel:${cancelToken}`).setLabel('Cancel Order').setStyle(ButtonStyle.Secondary).setDisabled(order.status !== 'resting'), new ButtonBuilder().setCustomId(`st:close:${closeToken}`).setLabel('Close 50%').setStyle(ButtonStyle.Secondary)));
      }
      const sent = await original.reply({ content: text?.slice(0, 1800), embeds: [embed], components, allowedMentions: { parse: [], repliedUser: false } });
      return { status: 'sent', messageId: sent.id, url: sent.url };
    } catch (error) { return { status: 'error', error: String(error) }; }
  }
}
