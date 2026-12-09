import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

const warCommand = {
  data: new SlashCommandBuilder()
    .setName('war')
    .setDescription('Post a VICTIM war announcement in this channel')
    .addStringOption(option =>
      option
        .setName('ip')
        .setDescription('Server IP')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('timing')
        .setDescription('War timing')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('leader')
        .setDescription('War Leader name')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('vc')
        .setDescription('Voice channel name')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('enemy')
        .setDescription('Enemy Team name')
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('allies')
        .setDescription('Allies name')
        .setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    const ip = interaction.options.getString('ip');
    const timing = interaction.options.getString('timing');
    const leader = interaction.options.getString('leader');
    const vc = interaction.options.getString('vc');
    const enemy = interaction.options.getString('enemy');
    const allies = interaction.options.getString('allies');

    const announcement =
      `⚔️ **VICTIM — WAR ANNOUNCEMENT** ⚔️\n\n` +
      `🌐 **Server IP:** \`${ip}\`\n` +
      `⏰ **Timing:** \`${timing}\`\n` +
      `👑 **War Leader:** \`${leader}\`\n` +
      `🔊 **VC:** ${vc}\n\n` +
      `🎯 **Enemy Team:** \`${enemy}\`\n` +
      `🤝 **Allies:** \`${allies}\`\n\n` +
      `⚡ *Please join on time and follow Leader callouts!*\n` +
      `🔊 *Join Team Vc!*`;

    await interaction.reply({ content: announcement });
  },
};

export const data = warCommand.data;
export const execute = warCommand.execute;
export default warCommand;
