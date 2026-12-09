import { EmbedBuilder } from 'discord.js';

const STAFF_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];

export function parseDurationToMs(input) {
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

export async function ensureInactiveTable(pool) {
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

function hasStaffPermission(member) {
  if (!member) return false;
  if (member.permissions?.has('Administrator')) return true;
  return Boolean(member.roles?.cache?.some((r) => STAFF_ROLES.includes(r.name)));
}

async function handleInactiveButton(interaction, pool) {
  const customId = interaction.customId;
  if (!customId.startsWith('inactive_accept:') && !customId.startsWith('inactive_decline:')) {
    return false;
  }

  await interaction.deferReply({ ephemeral: true });

  if (!hasStaffPermission(interaction.member)) {
    await interaction.editReply('❌ Only staff (**[+] Manager**, **[+] Co Owner**, **[+] Co Founder**, or **Administrator**) can respond to inactive requests.');
    return true;
  }

  const isAccept = customId.startsWith('inactive_accept:');
  const requestId = customId.split(':')[1];

  await ensureInactiveTable(pool);
  const res = await pool.query(
    `SELECT * FROM victim_inactive_requests WHERE request_id = $1`,
    [requestId]
  );

  const row = res.rows[0];
  if (!row) {
    await interaction.editReply('❌ Inactive request not found in database.');
    return true;
  }

  if (row.status !== 'pending') {
    await interaction.editReply(`❌ This request is already **${row.status}**.`);
    return true;
  }

  const now = Date.now();
  const newStatus = isAccept ? 'accepted' : 'declined';
  const expiresAt = isAccept ? now + Number(row.duration_ms) : null;

  await pool.query(
    `UPDATE victim_inactive_requests
     SET status = $1, decided_by = $2, decided_at = $3, expires_at = $4
     WHERE request_id = $5`,
    [newStatus, interaction.user.id, now, expiresAt, requestId]
  );

  try {
    const guild = interaction.guild || (await interaction.client.guilds.fetch(row.guild_id));
    const targetMember = await guild.members.fetch(row.user_id).catch(() => null);

    if (isAccept && targetMember && targetMember.moderatable) {
      const maxTimeoutMs = 28 * 24 * 60 * 60 * 1000;
      const timeoutMs = Math.min(Number(row.duration_ms), maxTimeoutMs);
      await targetMember.timeout(timeoutMs, `Approved inactive request (${row.duration_text}): ${row.reason}`).catch(() => null);
    }

    if (targetMember) {
      const dmText = isAccept
        ? `Your inactive request for **${row.duration_text}** has been **accepted** by ${interaction.user.tag}.`
        : `Your inactive request for **${row.duration_text}** has been **declined** by ${interaction.user.tag}.`;
      await targetMember.send(dmText).catch(() => null);
    }

    if (interaction.message) {
      const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0] || new EmbedBuilder())
        .setColor(isAccept ? 0x2ecc71 : 0xe74c3c)
        .spliceFields(3, 1, {
          name: 'Status',
          value: isAccept ? `Accepted by ${interaction.user.tag}` : `Declined by ${interaction.user.tag}`,
          inline: false,
        });

      await interaction.message.edit({
        embeds: [updatedEmbed],
        components: [],
      }).catch(() => null);
    }
  } catch (err) {
    console.error('Error handling inactive decision:', err);
  }

  await interaction.editReply(`✅ Request **${newStatus}**.`);
  return true;
}

async function processExpiredRequests(client, pool) {
  try {
    await ensureInactiveTable(pool);
    const now = Date.now();
    const expired = await pool.query(
      `SELECT * FROM victim_inactive_requests
       WHERE status = 'accepted' AND expires_at IS NOT NULL AND expires_at <= $1 AND timeout_applied = FALSE`,
      [now]
    );

    for (const row of expired.rows) {
      try {
        const guild = await client.guilds.fetch(row.guild_id).catch(() => null);
        const member = guild ? await guild.members.fetch(row.user_id).catch(() => null) : null;

        if (member && member.moderatable && member.communicationDisabledUntilTimestamp) {
          await member.timeout(null, 'Inactive period ended').catch(() => null);
        }

        if (member) {
          await member.send(`Your inactive period (**${row.duration_text}**) has ended. Welcome back!`).catch(() => null);
        }

        await pool.query(
          `UPDATE victim_inactive_requests SET timeout_applied = TRUE WHERE request_id = $1`,
          [row.request_id]
        );
      } catch (err) {
        console.error('Error expiring inactive request:', err);
      }
    }
  } catch (err) {
    console.error('Error checking expired inactive requests:', err);
  }
}

export function initInactiveSystem(client) {
  const pool = client?.db?.db?.pool || client?.db?.pool || null;
  if (!pool) return;

  ensureInactiveTable(pool).catch((err) => console.error('Failed to ensure inactive table:', err));

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton()) return;
    try {
      await handleInactiveButton(interaction, pool);
    } catch (err) {
      console.error('Inactive button error:', err);
    }
  });

  setInterval(() => {
    processExpiredRequests(client, pool);
  }, 60 * 1000);
}
