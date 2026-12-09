import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

const TEAM_ROLE = '[+] VICTIM';
const ALLOWED_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];

const dmCommand = {
  data: new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a plain message to all members with the [+] VICTIM role')
    .addStringOption(option =>
      option
        .setName('message')
        .setDescription('Exact message to send in DM')
        .setRequired(true)
    ),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const member = interaction.member;
    const isAdmin = member?.permissions?.has(PermissionFlagsBits.Administrator);
    const hasAllowedRole = member?.roles?.cache?.some(r => ALLOWED_ROLES.includes(r.name));

    if (!isAdmin && !hasAllowedRole) {
      return interaction.editReply(
        '❌ Only **Administrator**, **[+] Manager**, **[+] Co Owner**, or **[+] Co Founder** can use this command.'
      );
    }

    const text = interaction.options.getString('message');
    const role = interaction.guild.roles.cache.find(r => r.name === TEAM_ROLE);

    if (!role) {
      return interaction.editReply(`❌ Role "${TEAM_ROLE}" not found in this server.`);
    }

    await interaction.guild.members.fetch().catch(() => {});
    const targets = interaction.guild.members.cache.filter(
      m => !m.user.bot && m.roles.cache.has(role.id)
    );

    if (targets.size === 0) {
      return interaction.editReply(`❌ No non-bot members found with the **${TEAM_ROLE}** role.`);
    }

    let sent = 0;
    let failed = 0;

    for (const [, targetMember] of targets) {
      try {
        await targetMember.send({ content: text });
        sent++;
      } catch {
        failed++;
      }
    }

    await interaction.editReply(
      `✅ Sent to **${sent}** member(s) with **${TEAM_ROLE}** role.${failed ? ` (${failed} failed)` : ''}`
    );
  },
};

export const data = dmCommand.data;
export const execute = dmCommand.execute;
export default dmCommand;
