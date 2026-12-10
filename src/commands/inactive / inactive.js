import {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';

const TEAM_ROLE = '[+] VICTIM';
const NOTICE_CHANNEL_NAME = '🍁・ɪɴᴀᴄᴛɪᴠᴇ-ɴᴏᴛɪᴄᴇ';
const STAFF_PING_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];

function parseDurationToMs(input) {
  if (!input || typeof input !== 'string') return null;
  const match = input.trim().toLowerCase().match(/^(\d+)\s*(m|h|d|w)$/);
  if (!match) return null;

  const value = parseInt(match[1], 10);
  const unit = match[2];
  if (!Number.isFinite(value) || value <= 0) return null;

  const multipliers = {
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
  };

  return value * multipliers[unit];
}

async function ensureInactiveTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS victim_inactive_requests (
      request_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT,
      user_id TEXT NOT NULL,
      duration_text TEXT NOT NULL,
      duration_ms BIGINT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at BIGINT NOT NULL,
      decided_by TEXT,
      decided_at BIGINT,
      expires_at BIGINT,
      timeout_applied BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);
}

function getNoticeChannel(guild) {
  return (
    guild.channels.cache.find((c) => c.name === NOTICE_CHANNEL_NAME) ||
    guild.channels.cache.find((c) => c.name && c.name.includes('inactive-notice')) ||
    null
  );
}

function getFallbackInactiveMap(client) {
  if (!client.__fallbackInactiveRequests) {
    client.__fallbackInactiveRequests = new Map();
  }
  return client.__fallbackInactiveRequests;
}

const command = {
  data: new SlashCommandBuilder()
    .setName('inactive')
    .setDescription('Submit a VICTIM inactive (LOA) request')
    .addStringOption((opt) =>
      opt
        .setName('duration')
        .setDescription('Duration (e.g. 1d, 3d, 2h, 1w)')
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('reason')
        .setDescription('Reason for going inactive')
        .setRequired(true)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const isTeamMember = interaction.member?.roles?.cache?.some((r) => r.name === TEAM_ROLE);
    if (!isTeamMember) {
      return interaction.editReply(`Only **${TEAM_ROLE}** members can use this command.`);
    }

    const duration = interaction.options.getString('duration').trim();
    const reason = interaction.options.getString('reason').trim();
    const durationMs = parseDurationToMs(duration);

    if (!durationMs) {
      return interaction.editReply('Invalid duration. Use format like `30m`, `2h`, `1d`, `3d`, or `1w`.');
    }

    const noticeChannel = getNoticeChannel(interaction.guild);
    if (!noticeChannel) {
      return interaction.editReply(`Channel **#${NOTICE_CHANNEL_NAME}** not found.`);
    }

    const pool = interaction.client?.db?.db?.pool || interaction.client?.db?.pool || null;
    const fallbackMap = getFallbackInactiveMap(interaction.client);

    try {
      const requestId = `${interaction.guildId}_${interaction.user.id}_${Date.now()}`;
      const record = {
        request_id: requestId,
        guild_id: interaction.guildId,
        channel_id: noticeChannel.id,
        message_id: null,
        user_id: interaction.user.id,
        duration_text: duration,
        duration_ms: durationMs,
        reason,
        status: 'pending',
        created_at: Date.now(),
        decided_by: null,
        decided_at: null,
        expires_at: null,
        timeout_applied: false,
      };

      let usingDb = false;
      if (pool) {
        try {
          await ensureInactiveTable(pool);
          await pool.query(
            `INSERT INTO victim_inactive_requests (
              request_id, guild_id, channel_id, message_id, user_id,
              duration_text, duration_ms, reason, status, created_at
            ) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, 'pending', $8)`,
            [
              requestId,
              interaction.guildId,
              noticeChannel.id,
              interaction.user.id,
              duration,
              durationMs,
              reason,
              record.created_at,
            ]
          );
          usingDb = true;
        } catch {
          fallbackMap.set(requestId, record);
        }
      } else {
        fallbackMap.set(requestId, record);
      }

      const mentions = STAFF_PING_ROLES
        .map((name) => {
          const role = interaction.guild.roles.cache.find((r) => r.name === name);
          return role ? `<@&${role.id}>` : `**${name}**`;
        })
        .join(' ');

      const embed = new EmbedBuilder()
        .setColor(0x9b59b6)
        .setAuthor({
          name: interaction.user.username,
          iconURL: interaction.user.displayAvatarURL(),
        })
        .setTitle('VICTIM — INACTIVE REQUEST (LOA)')
        .addFields(
          { name: 'Member', value: `${interaction.user} (\`${interaction.user.id}\`)`, inline: false },
          { name: 'Duration', value: duration, inline: false },
          { name: 'Reason', value: reason, inline: false },
          { name: 'Status', value: 'Pending Review', inline: false }
        )
        .setTimestamp();

      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`inactive_accept:${requestId}`)
          .setLabel('Accept')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`inactive_decline:${requestId}`)
          .setLabel('Decline')
          .setStyle(ButtonStyle.Danger)
      );

      const msg = await noticeChannel.send({
        content: mentions,
        embeds: [embed],
        components: [buttons],
      });

      record.message_id = msg.id;
      fallbackMap.set(requestId, record);

      if (usingDb && pool) {
        await pool
          .query(`UPDATE victim_inactive_requests SET message_id = $1 WHERE request_id = $2`, [
            msg.id,
            requestId,
          ])
          .catch(() => {});
      }

      return interaction.editReply(`Your application is submitted in ${noticeChannel}.`);
    } catch (err) {
      return interaction.editReply(`Failed to submit request: ${err.message}`);
    }
  },
};

export const data = command.data;
export const execute = command.execute;
export default command;
