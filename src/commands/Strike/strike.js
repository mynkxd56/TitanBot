import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { applyStrike, canModerate } from '../services/strikeSystem.js';

export const data = new SlashCommandBuilder()
  .setName('strike')
  .setDescription('Issue a strike to a team member')
  .addUserOption((opt) =>
    opt
      .setName('user')
      .setDescription('Member to strike')
      .setRequired(true)
  )
  .addStringOption((opt) =>
    opt
      .setName('reason')
      .setDescription('Reason for the strike')
      .setRequired(true)
  );

export async function execute(interaction) {
  if (!canModerate(interaction)) {
    return interaction.reply({
      content: 'You do not have permission to use `/strike`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const targetUser = interaction.options.getUser('user', true);
  const reason = interaction.options.getString('reason', true);
  const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

  if (!member) {
    return interaction.reply({
      content: 'Member not found in this server.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await applyStrike({
      guild: interaction.guild,
      targetMember: member,
      moderator: interaction.user,
      reason,
    });

    await interaction.editReply(
      `Strike logged (**#${result.strikeId}**) for ${member}. Active count: **${result.countAfter}/3**. ${result.actionSummary}. DM: ${result.dmSent ? 'Sent' : 'Failed'}.`
    );
  } catch (err) {
    console.error(err);
    await interaction.editReply('Failed to apply strike. Check bot role hierarchy and DB logs.');
  }
}
