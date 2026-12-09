import {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';

const command = {
  data: new SlashCommandBuilder()
    .setName('apply_panel')
    .setDescription('Post the VICTIM recruitment application panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('VICTIM — APPLICATION')
      .setDescription(
        'Want to apply for **VICTIM**?\n\n' +
        'Click the **Apply** button below to start your application interview in DMs.'
      );

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('victim_apply_start')
        .setLabel('Apply')
        .setStyle(ButtonStyle.Primary)
    );

    await interaction.channel.send({
      embeds: [embed],
      components: [buttons],
    });

    return interaction.reply({
      content: 'Application panel posted.',
      ephemeral: true,
    });
  },
};

export const data = command.data;
export const execute = command.execute;
export default command;
import {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';

const command = {
  data: new SlashCommandBuilder()
    .setName('apply_panel')
    .setDescription('Post the VICTIM recruitment application panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('VICTIM — APPLICATION')
      .setDescription(
        'Want to apply for **VICTIM**?\n\n' +
        'Click the **Apply** button below to start your application interview in DMs.'
      );

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('victim_apply_start')
        .setLabel('Apply')
        .setStyle(ButtonStyle.Primary)
    );

    await interaction.channel.send({
      embeds: [embed],
      components: [buttons],
    });

    return interaction.reply({
      content: 'Application panel posted.',
      ephemeral: true,
    });
  },
};

export const data = command.data;
export const execute = command.execute;
export default command;
