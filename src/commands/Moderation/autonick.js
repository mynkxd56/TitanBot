import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

const PREFIX = 'VM | ';
const TEAM_ROLE_NAME = '[+] VICTIM';

// Optional: agar ID pata ho toh yahan daal dena (zyada reliable)
const TEAM_ROLE_ID = '';

export default {
  name: 'teamrole',
  data: new SlashCommandBuilder()
    .setName('teamrole')
    .setDescription('Toggle [+] VICTIM role and auto-manage VM | nickname prefix')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Target member').setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  async execute(interaction) {
    const target = interaction.options.getMember('user');
    if (!target) {
      return interaction.reply({ content: '❌ Member not found.', ephemeral: true });
    }

    const role =
      (TEAM_ROLE_ID && interaction.guild.roles.cache.get(TEAM_ROLE_ID)) ||
      interaction.guild.roles.cache.find((r) => r.name === TEAM_ROLE_NAME);

    if (!role) {
      return interaction.reply({
        content: `❌ Role **${TEAM_ROLE_NAME}** not found.`,
        ephemeral: true,
      });
    }

    const hasRole = target.roles.cache.has(role.id);
    const currentName = target.displayName;
    let nickNote = '';

    try {
      if (hasRole) {
        await target.roles.remove(role);
        if (currentName.startsWith(PREFIX)) {
          const cleanName = currentName.slice(PREFIX.length).trim() || target.user.username;
          await target.setNickname(cleanName.slice(0, 32)).catch(() => {
            nickNote = ' (could not remove nickname prefix—check role hierarchy)';
          });
        }
        return interaction.reply({
          content: `✅ Removed **${role.name}** from ${target}${nickNote}.`,
          ephemeral: true,
        });
      } else {
        await target.roles.add(role);
        if (!currentName.startsWith(PREFIX)) {
          const nextName = `${PREFIX}${currentName}`.slice(0, 32);
          await target.setNickname(nextName).catch(() => {
            nickNote = ' (could not set nickname prefix—check role hierarchy)';
          });
        }
        return interaction.reply({
          content: `✅ Added **${role.name}** to ${target}${nickNote}.`,
          ephemeral: true,
        });
      }
    } catch (err) {
      return interaction.reply({
        content: `❌ Failed to update role/nickname: ${err.message}`,
        ephemeral: true,
      });
    }
  },
};
