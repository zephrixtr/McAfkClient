// discordBot.js
// AFK Komuta Merkezi icin Discord slash-komut botu.
// /botlist  -> tum hesaplarin durumunu listeler
// /start    -> bir hesabi (veya hepsini) baslatir
// /stop     -> bir hesabi (veya hepsini) durdurur
// /addaccount -> Discord uzerinden yeni bir Minecraft hesabi ekler
//
// Bu, hesap basi webhook koprusunden (botManager.js icindeki relayToDiscord) FARKLI
// bir sistemdir: burasi komutlara CEVAP VEREN gercek bir Discord botudur, webhook ise
// sadece TEK YONLU (oyun ici sohbeti Discord'a) mesaj gonderir.

const { Client, GatewayIntentBits, SlashCommandBuilder, EmbedBuilder } = require('discord.js');

const commandDefs = [
    new SlashCommandBuilder()
        .setName('botlist')
        .setDescription('Tum hesaplarin durumunu listeler'),

    new SlashCommandBuilder()
        .setName('start')
        .setDescription('Bir hesabi veya (bos birakilirsa) tumunu baslatir')
        .addStringOption(o =>
            o.setName('hesap').setDescription('Baslatilacak hesabin kullanici adi (bos = tumu)').setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName('stop')
        .setDescription('Bir hesabi veya (bos birakilirsa) tumunu durdurur')
        .addStringOption(o =>
            o.setName('hesap').setDescription('Durdurulacak hesabin kullanici adi (bos = tumu)').setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName('addaccount')
        .setDescription('Yeni bir Minecraft hesabi ekler')
        .addStringOption(o => o.setName('username').setDescription('Minecraft kullanici adi').setRequired(true))
        .addStringOption(o => o.setName('host').setDescription('Sunucu adresi').setRequired(true))
        .addIntegerOption(o => o.setName('port').setDescription('Sunucu portu (varsayilan 25565)').setRequired(false))
        .addStringOption(o => o.setName('password').setDescription('/login sifresi (opsiyonel)').setRequired(false))
        .addStringOption(o =>
            o.setName('authtype').setDescription('Giris tipi').setRequired(false)
                .addChoices(
                    { name: 'Cracked / Offline', value: 'offline' },
                    { name: 'Microsoft / Premium', value: 'microsoft' }
                )
        )
        .addStringOption(o => o.setName('version').setDescription('Minecraft surumu (bos = otomatik)').setRequired(false))
        .addStringOption(o => o.setName('webhook').setDescription('Bu hesaba ozel discord webhook URL').setRequired(false))
        .addStringOption(o => o.setName('proxy').setDescription('Proxy URL (socks5://... veya http://...)').setRequired(false))
].map(c => c.toJSON());

class DiscordBotController {
    constructor(manager) {
        this.manager = manager;
        this.client = null;
    }

    isRunning() {
        return !!this.client;
    }

    async start(token) {
        if (!token) throw new Error('Discord bot token bos olamaz.');
        if (this.client) await this.stop();

        this.client = new Client({ intents: [GatewayIntentBits.Guilds] });

        this.client.once('ready', async () => {
            console.log(`[discord-bot] ${this.client.user.tag} olarak giris yapildi.`);
            try {
                for (const [, guild] of this.client.guilds.cache) {
                    await guild.commands.set(commandDefs);
                }
                console.log('[discord-bot] slash komutlari kaydedildi.');
            } catch (err) {
                console.log('[discord-bot] komut kaydi hatasi:', err.message);
            }
        });

        this.client.on('interactionCreate', (interaction) => this.handleInteraction(interaction));
        this.client.on('error', (err) => console.log('[discord-bot] hata:', err.message));

        await this.client.login(token);
    }

    async stop() {
        if (this.client) {
            try { await this.client.destroy(); } catch { /* yoksay */ }
            this.client = null;
        }
    }

    isAllowed(userId) {
        const allowed = this.manager.settings.discordBot?.allowedUserIds || [];
        // liste bossa herkese acik (kullanici bilerek bos birakmis olabilir), doluysa sadece izinliler
        return allowed.length === 0 || allowed.includes(String(userId));
    }

    async handleInteraction(interaction) {
        if (!interaction.isChatInputCommand()) return;

        if (!this.isAllowed(interaction.user.id)) {
            await interaction.reply({ content: 'Bu komutu kullanma yetkin yok.', ephemeral: true });
            return;
        }

        try {
            if (interaction.commandName === 'botlist') {
                await this.cmdBotlist(interaction);
            } else if (interaction.commandName === 'start') {
                await this.cmdStartStop(interaction, 'start');
            } else if (interaction.commandName === 'stop') {
                await this.cmdStartStop(interaction, 'stop');
            } else if (interaction.commandName === 'addaccount') {
                await this.cmdAddAccount(interaction);
            }
        } catch (err) {
            const msg = `Komut calistirilirken hata olustu: ${err.message}`;
            if (interaction.deferred || interaction.replied) {
                await interaction.followUp({ content: msg, ephemeral: true });
            } else {
                await interaction.reply({ content: msg, ephemeral: true });
            }
        }
    }

    async cmdBotlist(interaction) {
        const state = this.manager.getState();
        if (!state.accounts.length) {
            await interaction.reply({ content: 'Henuz hicbir hesap eklenmemis.', ephemeral: true });
            return;
        }
        const statusEmoji = { running: '\ud83d\udfe2', connecting: '\ud83d\udfe1', stopped: '\ud83d\udd34' };
        const lines = state.accounts.map(a => {
            const extras = [];
            if (a.hasProxy) extras.push('proxy');
            if (a.hasWebhook) extras.push('webhook');
            const extraStr = extras.length ? ` _(${extras.join(', ')})_` : '';
            return `${statusEmoji[a.status] || '\u26aa'} **${a.username}** \u2014 ${a.host}:${a.port} (${a.authType === 'microsoft' ? 'Microsoft' : 'Offline'})${extraStr}`;
        });
        const embed = new EmbedBuilder()
            .setTitle('AFK Komuta Merkezi \u2014 Hesap Listesi')
            .setDescription(lines.join('\n'))
            .setColor(0x22c55e);
        await interaction.reply({ embeds: [embed], ephemeral: true });
    }

    async cmdStartStop(interaction, action) {
        const hesap = interaction.options.getString('hesap');
        const state = this.manager.getState();

        if (!hesap) {
            if (action === 'start') this.manager.startAll(); else this.manager.stopAll();
            await interaction.reply({
                content: `Tum hesaplar icin ${action === 'start' ? 'baslatma' : 'durdurma'} komutu gonderildi.`,
                ephemeral: true
            });
            return;
        }

        const acc = state.accounts.find(a => a.username.toLowerCase() === hesap.toLowerCase());
        if (!acc) {
            await interaction.reply({ content: `'${hesap}' adinda bir hesap bulunamadi.`, ephemeral: true });
            return;
        }
        if (action === 'start') this.manager.startBot(acc.id); else this.manager.stopBot(acc.id);
        await interaction.reply({
            content: `${acc.username} icin ${action === 'start' ? 'baslatma' : 'durdurma'} komutu gonderildi.`,
            ephemeral: true
        });
    }

    async cmdAddAccount(interaction) {
        const cfg = {
            username: interaction.options.getString('username'),
            host: interaction.options.getString('host'),
            port: interaction.options.getInteger('port') || 25565,
            password: interaction.options.getString('password') || '',
            authType: interaction.options.getString('authtype') || 'offline',
            version: interaction.options.getString('version') || '',
            webhook: interaction.options.getString('webhook') || '',
            proxy: interaction.options.getString('proxy') || ''
        };
        const acc = this.manager.addAccount(cfg);
        await interaction.reply({
            content: `Hesap eklendi: **${acc.username}** (${acc.host}:${acc.port}). Baslatmak icin \`/start hesap:${acc.username}\` kullanabilirsin.`,
            ephemeral: true
        });
    }
}

module.exports = DiscordBotController;
