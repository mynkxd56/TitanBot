import { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } from 'discord.js';

const MAX_POINTS_PER_USER_DAY = 10;
const TARGET_REQUIRED_ROLE = '[+] VICTIM';
const ALLOWED_STAFF_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];

async function ensurePointsTable(pool) {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS victim_war_points (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      total_points INTEGER NOT NULL DEFAULT 0,
      daily_points INTEGER NOT NULL DEFAULT 0,
      last_day TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );
  `);
}

const pointsAddCommand = {
  data: new SlashCommandBuilder()
    .setName('points_add')
    .setDescription('Add war points to a VICTIM member (Max 10 per day)')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('Select the member')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('points')
        .setDescription('Points to add (Max 10)')
        .setRequired(true)
        .setMinValue(1)
    ),

  async execute(interaction) {
    await interaction.deferReply();

    const executor = interaction.member;
    const isAdmin = executor.permissions.has(PermissionFlagsBits.Administrator);
    const hasStaffRole = executor.roles.cache.some(role =>
      ALLOWED_STAFF_ROLES.includes(role.name)
    );

    if (!isAdmin && !hasStaffRole) {
      return interaction.editReply(
        '❌ You do not have permission to use this command. Only **Administrator**, **[+] Manager**, **[+] Co Owner**, or **[+] Co Founder** can add points.'
      );
    }

    const targetUser = interaction.options.getUser('user');
    const pointsToAdd = interaction.options.getInteger('points');
    const guildId = interaction.guildId;
    const todayKey = new Date().toISOString().slice(0, 10);

    if (targetUser.bot) {
      return interaction.editReply('❌ You cannot add war points to a bot.');
    }

    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) {
      return interaction.editReply('❌ Member not found in this server.');
    }

    const hasVictimRole = targetMember.roles.cache.some(
      role => role.name === TARGET_REQUIRED_ROLE
    );

    if (!hasVictimRole) {
      return interaction.editReply(
        `❌ ${targetUser} does not have the **[+] VICTIM** team role.`
      );
    }

    if (pointsToAdd > MAX_POINTS_PER_USER_DAY) {
      return interaction.editReply(
        `⚠️ **Max limit reached!** You cannot give more than **${MAX_POINTS_PER_USER_DAY}** points at once.`
      );
    }

    const pool = interaction.client?.db?.db?.pool || interaction.client?.db?.pool || null;

    let totalPoints = pointsToAdd;
    let dailyPoints = pointsToAdd;

    if (pool) {
      try {
        await ensurePointsTable(pool);

        const existingRes = await pool.query(
          `SELECT total_points, daily_points, last_day FROM victim_war_points WHERE guild_id = $1 AND user_id = $2`,
          [guildId, targetUser.id]
        );

        let currentTotal = 0;
        let currentDaily = 0;

        if (existingRes.rows.length > 0) {
          const row = existingRes.rows[0];
          currentTotal = Number(row.total_points) || 0;
          currentDaily = row.last_day === todayKey ? Number(row.daily_points) || 0 : 0;
        }

        if (currentDaily + pointsToAdd > MAX_POINTS_PER_USER_DAY) {
          const remaining = Math.max(0, MAX_POINTS_PER_USER_DAY - currentDaily);
          return interaction.editReply(
            `⚠️ **Daily max limit reached!** ${targetUser} can only receive **${remaining}** more point(s) today (**${currentDaily}/${MAX_POINTS_PER_USER_DAY}** already given today).`
          );
        }

        totalPoints = currentTotal + pointsToAdd;
        dailyPoints = currentDaily + pointsToAdd;

        await pool.query(
          `INSERT INTO victim_war_points (guild_id, user_id, total_points, daily_points, last_day)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (guild_id, user_id)
           DO UPDATE SET
             total_points = EXCLUDED.total_points,
             daily_points = EXCLUDED.daily_points,
             last_day = EXCLUDED.last_day`,
          [guildId, targetUser.id, totalPoints, dailyPoints, todayKey]
        );
      } catch (err) {
        return interaction.editReply(`❌ Database error: ${err.message}`);
      }
    }

    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setDescription(
        `✅ **+${pointsToAdd} Points added to ${targetUser}!**\n` +
        `📊 **Total Points:** \`${totalPoints}\`\n` +
        `🎯 **Given Today:** \`${dailyPoints}/${MAX_POINTS_PER_USER_DAY}\``
      );

    await interaction.editReply({ embeds: [embed] });
  },
};

export const data = pointsAddCommand.data;
export const execute = pointsAddCommand.execute;
export default pointsAddCommand;
