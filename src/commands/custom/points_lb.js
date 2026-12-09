import { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } from 'discord.js';

const TEAM_ROLE = '[+] VICTIM';
const STAFF_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];

function getCurrentWeekKey() {
  const now = new Date();
  const utcDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = utcDate.getUTCDay(); // 0 = Sun, 1 = Mon ...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  utcDate.setUTCDate(utcDate.getUTCDate() + diffToMonday);
  return utcDate.toISOString().slice(0, 10);
}

async function ensurePointsTable(pool) {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS victim_war_points (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      total_points INTEGER NOT NULL DEFAULT 0,
      daily_points INTEGER NOT NULL DEFAULT 0,
      last_day TEXT NOT NULL,
      week_key TEXT,
      PRIMARY KEY (guild_id, user_id)
    );
  `);
  await pool.query(`
    ALTER TABLE victim_war_points
    ADD COLUMN IF NOT EXISTS week_key TEXT;
  `);
}

const pointsLbCommand = {
  data: new SlashCommandBuilder()
    .setName('points_lb')
    .setDescription('View the VICTIM weekly war points leaderboard'),

  async execute(interaction) {
    await interaction.deferReply();

    const member = interaction.member;
    const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator);
    const hasTeamRole = member.roles.cache.some(r => r.name === TEAM_ROLE);
    const hasStaffRole = member.roles.cache.some(r => STAFF_ROLES.includes(r.name));

    if (!isAdmin && !hasTeamRole && !hasStaffRole) {
      return interaction.editReply(
        `❌ Only members with the **${TEAM_ROLE}** role can view the leaderboard.`
      );
    }

    const pool = interaction.client?.db?.db?.pool || interaction.client?.db?.pool || null;
    if (!pool) {
      return interaction.editReply('❌ Database is not connected.');
    }

    const currentWeekKey = getCurrentWeekKey();

    try {
      await ensurePointsTable(pool);

      // Reset points when a new Monday week begins
      await pool.query(
        `UPDATE victim_war_points
         SET total_points = 0, daily_points = 0, week_key = $2
         WHERE guild_id = $1 AND (week_key IS DISTINCT FROM $2)`,
        [interaction.guildId, currentWeekKey]
      );

      const res = await pool.query(
        `SELECT user_id, total_points
         FROM victim_war_points
         WHERE guild_id = $1 AND total_points > 0
         ORDER BY total_points DESC, user_id ASC`,
        [interaction.guildId]
      );

      const rows = res.rows;
      const topTen = rows.slice(0, 10);

      let lbText = '';
      if (topTen.length === 0) {
        lbText = 'No points recorded yet for this week.';
      } else {
        lbText = topTen
          .map((row, idx) => `#${idx + 1} <@${row.user_id}> — **${Number(row.total_points)} Points**`)
          .join('\n');
      }

      const userIndex = rows.findIndex(r => r.user_id === interaction.user.id);
      const userRank = userIndex !== -1 ? `#${userIndex + 1}` : 'Unranked';
      const userPoints = userIndex !== -1 ? Number(rows[userIndex].total_points) : 0;

      const embed = new EmbedBuilder()
        .setColor(0xf1c40f)
        .setTitle('🏆 VICTIM — WEEKLY POINTS LEADERBOARD 🏆')
        .setDescription(
          `${lbText}\n\n` +
          `────────────────────\n` +
          `📍 **Your Rank:** \`${userRank}\` • **Your Points:** \`${userPoints} Points\`\n\n` +
          `🔄 *Leaderboard resets every **Monday**!*`
        )
        .setFooter({ text: 'Leaderboard tracks weekly points • Resets every Monday' });

      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      await interaction.editReply(`❌ Database error: ${err.message}`);
    }
  },
};

export const data = pointsLbCommand.data;
export const execute = pointsLbCommand.execute;
export default pointsLbCommand;
