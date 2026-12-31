import { EmbedBuilder, PermissionsBitField } from 'discord.js';
import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

export const STRIKE_CONFIG = {
  strike1RoleId: '1588209343466315796',
  strike2RoleId: '1588209423313019091',
  teamRoleId: '1574049965670404165', // [+] VICTIM
  logChannelId: '1588214887388287098',
  teamName: 'TEAM VICTIM | AS',

  // Highest -> Lowest ([+] roles only; main team role stays safe during demotions)
  rankLadderByName: [
    '[+] Founder(s)',
    '[+] Co Founder',
    '[+] Owner(s)',
    '[+] Co Owner',
    '[+] Supreme Leader',
    '[+] Manager',
    '[+] Leader',
    '[+] Co Leader',
    '[+] Retired Leadz',
    '[+] TvT Manager',
    '[+]Glacier(s)',
    '[+] Admin(s)',
    '[+] Mod',
    '[+] HOMIEs',
    '[+] Supreme Overlord',
    '[+] War Carries',
    '[+] War Commander',
    '[+] Branch-Leader',
    '[+] Captain',
    '[+] Officer',
    '[+] Recruiter',
    '[+] Sword Leader',
    '[+] Sword',
    '[+] Grinder Leader',
    '[+] Grinder',
    '[+] Partner',
    '[+] Vip',
    '[+] Member(s)',
    '[+] On Leave',
  ],

  // Never add/remove/demote these
  ignoredRoleNames: new Set(['[+] Ally Leader', '[+] Ally', '[+] Bot']),
};

export async function initStrikeDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS strikes (
      id SERIAL PRIMARY KEY,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      strike_number INT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS strike_counts (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      active_count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id)
    );
  `);
}

function getLadderRolesOnMember(member) {
  const ladder = STRIKE_CONFIG.rankLadderByName;
  const matched = [];

  for (const role of member.roles.cache.values()) {
    if (role.id === STRIKE_CONFIG.teamRoleId) continue;
    if (STRIKE_CONFIG.ignoredRoleNames.has(role.name)) continue;
    if (!role.name.startsWith('[+]')) continue;

    const idx = ladder.indexOf(role.name);
    if (idx !== -1) matched.push({ role, idx });
  }

  matched.sort((a, b) => a.idx - b.idx);
  return matched;
}

export async function applyStrike({ guild, targetMember, moderator, reason }) {
  const client = await pool.connect();
  let strikeRecord;
  let newCount;

  try {
    await client.query('BEGIN');

    const countRes = await client.query(
      `SELECT active_count FROM strike_counts WHERE guild_id = $1 AND user_id = $2 FOR UPDATE`,
      [guild.id, targetMember.id]
    );

    const prevCount = countRes.rows[0]?.active_count ?? 0;
    newCount = prevCount + 1;

    const insertRes = await client.query(
      `INSERT INTO strikes (guild_id, user_id, moderator_id, strike_number, reason)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at`,
      [guild.id, targetMember.id, moderator.id, newCount, reason]
    );
    strikeRecord = insertRes.rows[0];

    await client.query(
      `INSERT INTO strike_counts (guild_id, user_id, active_count)
       VALUES ($1, $2, $3)
       ON CONFLICT (guild_id, user_id)
       DO UPDATE SET active_count = EXCLUDED.active_count`,
      [guild.id, targetMember.id, newCount]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  let roleSummary = '';
  let actionSummary = '';
  let dmEmbed;
  let logColor = 0xf59e0b;

  if (newCount === 1) {
    await targetMember.roles.add(STRIKE_CONFIG.strike1RoleId, `Strike 1: ${reason}`);
    roleSummary = `Added <@&${STRIKE_CONFIG.strike1RoleId}>`;
    actionSummary = 'Strike 1 warning applied';
    logColor = 0xf59e0b;

    dmEmbed = new EmbedBuilder()
      .setColor(logColor)
      .setTitle('⚠️ Strike 1 / 3 — Warning')
      .setDescription(`You have received your **1st strike** in **${STRIKE_CONFIG.teamName}**.`)
      .addFields(
        { name: 'Reason', value: reason },
        { name: 'Role Updated', value: 'Added `@Strike 1`' }
      )
      .setFooter({ text: 'Please follow the team rules. Reaching 3 strikes will lead to a rank demotion or removal from the team.' });
  } else if (newCount === 2) {
    if (targetMember.roles.cache.has(STRIKE_CONFIG.strike1RoleId)) {
      await targetMember.roles.remove(STRIKE_CONFIG.strike1RoleId, `Strike 2: ${reason}`);
    }
    await targetMember.roles.add(STRIKE_CONFIG.strike2RoleId, `Strike 2: ${reason}`);
    roleSummary = `Removed <@&${STRIKE_CONFIG.strike1RoleId}> • Added <@&${STRIKE_CONFIG.strike2RoleId}>`;
    actionSummary = 'Strike 2 final warning applied';
    logColor = 0xf97316;

    dmEmbed = new EmbedBuilder()
      .setColor(logColor)
      .setTitle('⚠️ Strike 2 / 3 — Final Warning')
      .setDescription(`You have received your **2nd strike** in **${STRIKE_CONFIG.teamName}**.`)
      .addFields(
        { name: 'Reason', value: reason },
        { name: 'Role Updated', value: 'Removed `@Strike 1` • Added `@Strike 2`' }
      )
      .setFooter({ text: 'This is your final warning. One more strike will result in a rank demotion or removal from the team.' });
  } else {
    if (targetMember.roles.cache.has(STRIKE_CONFIG.strike2RoleId)) {
      await targetMember.roles.remove(STRIKE_CONFIG.strike2RoleId, `Strike 3 reset: ${reason}`);
    }
    if (targetMember.roles.cache.has(STRIKE_CONFIG.strike1RoleId)) {
      await targetMember.roles.remove(STRIKE_CONFIG.strike1RoleId, `Strike 3 reset: ${reason}`);
    }

    const ladderRoles = getLadderRolesOnMember(targetMember);
    const hasTeamRole = targetMember.roles.cache.has(STRIKE_CONFIG.teamRoleId);

    if (ladderRoles.length > 0) {
      const highest = ladderRoles[0];
      const nextRoleName = STRIKE_CONFIG.rankLadderByName[highest.idx + 1];
      const nextRole = nextRoleName
        ? guild.roles.cache.find((r) => r.name === nextRoleName)
        : null;

      await targetMember.roles.remove(highest.role.id, `Strike 3 demotion: ${reason}`);
      if (nextRole && !STRIKE_CONFIG.ignoredRoleNames.has(nextRole.name)) {
        await targetMember.roles.add(nextRole.id, `Strike 3 demotion: ${reason}`);
        actionSummary = `Demoted ${highest.role.name} → ${nextRole.name} (Team role kept)`;
      } else {
        actionSummary = `Removed ${highest.role.name} (Team role kept)`;
      }
      roleSummary = `Removed <@&${STRIKE_CONFIG.strike2RoleId}> • ${actionSummary}`;
    } else if (hasTeamRole) {
      await targetMember.roles.remove(STRIKE_CONFIG.teamRoleId, `Strike 3 removal: ${reason}`);
      actionSummary = `Removed Team role <@&${STRIKE_CONFIG.teamRoleId}>`;
      roleSummary = `Removed <@&${STRIKE_CONFIG.strike2RoleId}> • ${actionSummary}`;
    } else {
      actionSummary = 'No eligible rank/Team role to remove (ignored roles untouched)';
      roleSummary = `Removed <@&${STRIKE_CONFIG.strike2RoleId}>`;
    }

    await pool.query(
      `UPDATE strike_counts SET active_count = 0 WHERE guild_id = $1 AND user_id = $2`,
      [guild.id, targetMember.id]
    );

    logColor = 0xef4444;
    dmEmbed = new EmbedBuilder()
      .setColor(logColor)
      .setTitle('🚨 Strike 3 / 3 — Demoted / Removed')
      .setDescription(`You have reached 3 strikes in **${STRIKE_CONFIG.teamName}**.`)
      .addFields(
        { name: 'Reason', value: reason },
        { name: 'Action Taken', value: actionSummary },
        { name: 'Strike Count', value: 'Reset to `0 / 3`' }
      );
  }

  let dmSent = true;
  try {
    await targetMember.send({ embeds: [dmEmbed] });
  } catch {
    dmSent = false;
  }

  const logChannel = await guild.channels.fetch(STRIKE_CONFIG.logChannelId).catch(() => null);
  if (logChannel?.isTextBased()) {
    const logEmbed = new EmbedBuilder()
      .setColor(logColor)
      .setTitle(`Strike #${strikeRecord.id} — ${targetMember.user.tag}`)
      .addFields(
        { name: 'User', value: `${targetMember} (\`${targetMember.id}\`)`, inline: true },
        { name: 'Moderator', value: `${moderator} (\`${moderator.id}\`)`, inline: true },
        { name: 'Strike Level', value: `${newCount} / 3${newCount >= 3 ? ' (Reset → 0)' : ''}`, inline: true },
        { name: 'Reason', value: reason },
        { name: 'Roles / Action', value: roleSummary },
        { name: 'DM Status', value: dmSent ? 'Delivered' : 'Failed (DMs closed)', inline: true }
      )
      .setTimestamp();

    await logChannel.send({ embeds: [logEmbed] });
  }

  return { strikeId: strikeRecord.id, countAfter: newCount >= 3 ? 0 : newCount, actionSummary, dmSent };
}

export function canModerate(interaction) {
  return interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)
    || interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageRoles);
}
