import {
  Events,
  MessageFlags,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from 'discord.js';
import { logger } from '../utils/logger.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import {
  getBotMessage,
  isBotOwner,
  isCommandCategoryEnabled,
  isMaintenanceMode,
} from '../config/bot.js';
import botConfig from '../config/bot.js';
import { handleApplicationModal } from '../commands/Community/apply.js';
import { handleInteractionError, createError, ErrorTypes, ErrorCodes } from '../utils/errorHandler.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { createInteractionTraceContext, runWithTraceContext } from '../utils/logger.js';
import { validateChatInputPayloadOrThrow } from '../utils/commandInputValidation.js';
import { enforceAbuseProtection, formatCooldownDuration } from '../utils/abuseProtection.js';
import { isCommandEnabled } from '../services/commandAccessService.js';
import { resolveSlashAccessKey } from '../utils/messageAdapter.js';
import { isCollectorManagedComponent } from '../utils/collectorComponents.js';
import { ResponseCoordinator } from '../utils/responseCoordinator.js';
import { enforceDefaultCommandPermissions } from '../utils/permissionGuard.js';

const LOA_STAFF_ROLES = ['[+] Manager', '[+] Co Owner', '[+] Co Founder'];
const LOA_LEAVE_ROLE_NAME = '[+] On Leave';
const LOA_TABLE_SQL = `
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
`;

const APPLY_RECRUITER_ROLE_NAME = '[+] Recruiter';
const APPLY_TEAM_ROLE_NAME = '[+] VICTIM';
const APPLY_NICK_PREFIX = 'VM | ';
const APPLY_SUBMISSIONS_CHANNEL_NAME = 'ᴛᴇᴀᴍ-ᴀᴘᴘʟʏ-ᴀᴘᴘʟɪᴄᴀᴛɪᴏɴꜱ';
const APPLY_RESULTS_CHANNEL_NAME = '🍁・ʀᴇᴄʀᴜɪᴛ-ʀᴇꜱᴜʟᴛꜱ';

const APPLY_QUESTIONS = [
  "What's your username?",
  "What's your gender?",
  "Do you have a working microphone?",
  "What's your timezone and age?",
  "How much time can you dedicate to our team?",
  "Were you affiliated with any team/clan before? (If yes, name)",
  "Which gamemode do you main?",
];

const APPLY_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS victim_team_applications (
    app_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    answers_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at BIGINT NOT NULL,
    decided_by TEXT,
    decided_at BIGINT
  )
`;

function getDbPool(interaction, client) {
  return (
    client?.db?.db?.pool ||
    client?.db?.pool ||
    interaction?.client?.db?.db?.pool ||
    interaction?.client?.db?.pool ||
    null
  );
}

function getFallbackAppsMap(client) {
  if (!client.__fallbackApplications) {
    client.__fallbackApplications = new Map();
  }
  return client.__fallbackApplications;
}

function getFallbackInactiveMap(client) {
  if (!client.__fallbackInactiveRequests) {
    client.__fallbackInactiveRequests = new Map();
  }
  return client.__fallbackInactiveRequests;
}

function startLoaExpiryWatcher(client) {
  if (!client || client.__loaExpiryWatcherStarted) return;
  client.__loaExpiryWatcherStarted = true;

  setInterval(async () => {
    try {
      const pool = getDbPool(null, client);
      if (!pool) return;

      await pool.query(LOA_TABLE_SQL);

      const now = Date.now();
      const due = await pool.query(
        `SELECT * FROM victim_inactive_requests
         WHERE status = 'accepted'
           AND expires_at IS NOT NULL
           AND expires_at <= $1`,
        [now]
      );

      for (const row of due.rows || []) {
        await pool.query(
          `UPDATE victim_inactive_requests SET status = 'completed' WHERE request_id = $1`,
          [row.request_id]
        );

        const guild =
          client.guilds.cache.get(row.guild_id) ||
          (await client.guilds.fetch(row.guild_id).catch(() => null));

        if (guild) {
          const member = await guild.members.fetch(row.user_id).catch(() => null);
          const leaveRole = guild.roles.cache.find((r) => r.name === LOA_LEAVE_ROLE_NAME);
          if (member && leaveRole && member.roles.cache.has(leaveRole.id)) {
            await member.roles.remove(leaveRole, 'LOA duration completed').catch(() => {});
          }
        }

        const user = await client.users.fetch(row.user_id).catch(() => null);
        if (user) {
          const completeEmbed = new EmbedBuilder()
            .setColor(0x2ecc71)
            .setTitle('VICTIM — INACTIVE REQUEST COMPLETED')
            .setDescription(
              `Hello **${user.username}**, your Leave of Absence (**${row.duration_text}**) has ended and your request is now **Completed**.\n\n` +
                `Your **${LOA_LEAVE_ROLE_NAME}** role has been removed. Welcome back!`
            )
            .addFields(
              { name: 'Duration', value: String(row.duration_text || 'N/A'), inline: false },
              { name: 'Reason', value: String(row.reason || 'N/A'), inline: false }
            );
          await user.send({ embeds: [completeEmbed] }).catch(() => {});
        }
      }
    } catch (err) {
      logger.error('LOA expiry watcher error:', err);
    }
  }, 60 * 1000);
}

async function runDmInterview(client, guildId, applicantUser, promptMessage) {
  if (!client.__activeApplications) {
    client.__activeApplications = new Map();
  }

  if (client.__activeApplications.has(applicantUser.id)) {
    return promptMessage
      .edit({
        content: 'You already have an active application in progress.',
        embeds: [],
        components: [],
      })
      .catch(() => {});
  }

  client.__activeApplications.set(applicantUser.id, true);

  try {
    const dmChannel = await applicantUser.createDM();
    const answers = [];

    for (let i = 0; i < APPLY_QUESTIONS.length; i++) {
      const qEmbed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle(`Question ${i + 1} of ${APPLY_QUESTIONS.length}`)
        .setDescription(APPLY_QUESTIONS[i]);

      await dmChannel.send({ embeds: [qEmbed] });

      const collected = await dmChannel.awaitMessages({
        filter: (m) => m.author.id === applicantUser.id && !m.author.bot,
        max: 1,
        time: 5 * 60 * 1000,
      });

      if (!collected || collected.size === 0) {
        await dmChannel.send('Application timed out due to inactivity.');
        return;
      }

      answers.push(collected.first().content.trim());
    }

    const summaryLines = APPLY_QUESTIONS.map(
      (q, idx) => `**Q${idx + 1}. ${q}**\n${answers[idx] || 'N/A'}`
    ).join('\n\n');

    const confirmEmbed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('VICTIM — APPLICATION CONFIRMATION')
      .setDescription(`Please review your answers before submitting:\n\n${summaryLines}`);

    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`victim_apply_submit:${guildId}`)
        .setLabel('Submit')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`victim_apply_cancel:${guildId}`)
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Danger)
    );

    if (!client.__pendingSubmissions) {
      client.__pendingSubmissions = new Map();
    }
    client.__pendingSubmissions.set(`${applicantUser.id}:${guildId}`, {
      guildId,
      userId: applicantUser.id,
      answers,
    });

    await dmChannel.send({ embeds: [confirmEmbed], components: [confirmRow] });
  } catch (err) {
    logger.error('DM application interview error:', err);
  } finally {
    client.__activeApplications.delete(applicantUser.id);
  }
}

async function handleSelectMenuWithArgs(interaction, client, args, traceContext) {
  const [customId] = interaction.customId.split(':');
  const selectMenu = client.selectMenus.get(customId);

  if (!selectMenu) {
    if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) {
      return;
    }

    throw createError(
      `No select menu handler found for ${customId}`,
      ErrorTypes.CONFIGURATION,
      'This select menu is not available.',
      withTraceContext({ customId }, traceContext)
    );
  }

  try {
    await selectMenu.execute(interaction, client, args);
  } catch (error) {
    await handleInteractionError(
      interaction,
      error,
      withTraceContext(
        {
          type: 'select_menu',
          customId: interaction.customId,
        },
        traceContext
      )
    );
  }
}

const COMMAND_ERROR_SUBTYPES = {
  warn: 'warn_failed',
  kick: 'kick_failed',
  ban: 'ban_failed',
  unban: 'unban_failed',
  timeout: 'timeout_failed',
  untimeout: 'untimeout_failed',
  warnings: 'warnings_view_failed',
  ticket: 'ticket_failed',
  serverstats: 'serverstats_failed',
  gcreate: 'giveaway_failed',
  gend: 'giveaway_failed',
  gdelete: 'giveaway_failed',
  greroll: 'giveaway_failed',
};

function withTraceContext(context = {}, traceContext = {}) {
  return {
    traceId: traceContext.traceId,
    guildId: context.guildId || traceContext.guildId,
    userId: context.userId || traceContext.userId,
    command: context.commandName || traceContext.command,
    ...context,
  };
}

export default {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    startLoaExpiryWatcher(client);

    const interactionTraceContext = createInteractionTraceContext(interaction);
    interaction.traceContext = interactionTraceContext;
    interaction.traceId = interactionTraceContext.traceId;

    return runWithTraceContext(interactionTraceContext, async () => {
      try {
        InteractionHelper.patchInteractionResponses(interaction);
        ResponseCoordinator.attach(interaction);

        if (interaction.isChatInputCommand()) {
          try {
            logger.info(`Command executed: /${interaction.commandName} by ${interaction.user.tag}`, {
              event: 'interaction.command.received',
              traceId: interactionTraceContext.traceId,
              guildId: interaction.guildId,
              userId: interaction.user?.id,
              command: interaction.commandName,
            });

            validateChatInputPayloadOrThrow(
              interaction,
              withTraceContext(
                {
                  type: 'command_input_validation',
                  commandName: interaction.commandName,
                },
                interactionTraceContext
              )
            );

            const command = client.commands.get(interaction.commandName);

            if (!command) {
              throw createError(
                `No command matching ${interaction.commandName} was found.`,
                ErrorTypes.CONFIGURATION,
                'Sorry, that command does not exist.',
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext)
              );
            }

            if (isMaintenanceMode() && !isBotOwner(interaction.user.id)) {
              throw createError(
                'Bot is in maintenance mode',
                ErrorTypes.CONFIGURATION,
                getBotMessage('maintenanceMode'),
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext)
              );
            }

            if (!isCommandCategoryEnabled(command.category)) {
              throw createError(
                `Feature disabled for category ${command.category}`,
                ErrorTypes.CONFIGURATION,
                getBotMessage('commandDisabled'),
                withTraceContext(
                  { commandName: interaction.commandName, category: command.category },
                  interactionTraceContext
                )
              );
            }

            const defaultCooldownSec = Number(botConfig.commands?.defaultCooldown) || 0;
            if (defaultCooldownSec > 0 && !isBotOwner(interaction.user.id)) {
              const cooldownKey = `${interaction.user.id}:${interaction.commandName}`;
              const expiresAt = client.cooldowns.get(cooldownKey);

              if (expiresAt && Date.now() < expiresAt) {
                const remainingSec = Math.ceil((expiresAt - Date.now()) / 1000);
                throw createError(
                  `Default command cooldown active for ${interaction.commandName}`,
                  ErrorTypes.RATE_LIMIT,
                  getBotMessage('cooldownActive', { time: `${remainingSec}s` }),
                  withTraceContext(
                    { commandName: interaction.commandName, remainingSec },
                    interactionTraceContext
                  )
                );
              }

              client.cooldowns.set(cooldownKey, Date.now() + defaultCooldownSec * 1000);
            }

            const abuseProtection = await enforceAbuseProtection(
              interaction,
              command,
              interaction.commandName
            );
            if (!abuseProtection.allowed) {
              const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
              throw createError(
                `Risky command cooldown active for ${interaction.commandName}`,
                ErrorTypes.RATE_LIMIT,
                `This command is on cooldown. Please wait ${formattedCooldown} before trying again.`,
                withTraceContext(
                  {
                    commandName: interaction.commandName,
                    subtype: 'command_cooldown',
                    expected: true,
                    cooldownMs: abuseProtection.remainingMs,
                    cooldownWindowMs: abuseProtection.policy?.windowMs,
                    cooldownMaxAttempts: abuseProtection.policy?.maxAttempts,
                  },
                  interactionTraceContext
                )
              );
            }

            let guildConfig = null;
            if (interaction.guild) {
              guildConfig = await getGuildConfig(
                client,
                interaction.guild.id,
                interactionTraceContext
              );
              const accessKey = resolveSlashAccessKey(interaction);
              if (!(await isCommandEnabled(client, interaction.guild.id, accessKey, command.category))) {
                throw createError(
                  `Command ${accessKey} is disabled in this guild`,
                  ErrorTypes.CONFIGURATION,
                  'This command has been disabled for this server.',
                  withTraceContext(
                    { commandName: accessKey, guildId: interaction.guild.id },
                    interactionTraceContext
                  )
                );
              }
            }

            const permissionAllowed = await enforceDefaultCommandPermissions(interaction, command, {
              source: 'interactionCreate',
              guildConfig,
            });
            if (!permissionAllowed) {
              return;
            }

            await command.execute(interaction, guildConfig, client);
          } catch (error) {
            await handleInteractionError(
              interaction,
              error,
              withTraceContext(
                {
                  type: 'command',
                  commandName: interaction.commandName,
                  subtype:
                    COMMAND_ERROR_SUBTYPES[interaction.commandName] || error?.context?.subtype,
                },
                interactionTraceContext
              )
            );
          }
        } else if (interaction.isAutocomplete()) {
          const autocompleteCommand = client.commands.get(interaction.commandName);
          if (autocompleteCommand?.autocomplete) {
            try {
              await autocompleteCommand.autocomplete(interaction, client);
            } catch (error) {
              logger.error('Error handling command autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName,
              });
              await interaction.respond([]).catch(() => {});
            }
            return;
          }

          const focusedOption = interaction.options.getFocused(true);

          if (interaction.commandName === 'apply' && focusedOption.name === 'application') {
            try {
              const { getApplicationRoles } = await import('../utils/database.js');
              const roles = await getApplicationRoles(client, interaction.guildId);
              const roleName = interaction.options.getString('application', false);

              const filtered = roles.filter(
                (role) =>
                  role.enabled !== false &&
                  role.name.toLowerCase().startsWith(roleName?.toLowerCase() || '')
              );

              await interaction.respond(
                filtered.slice(0, 25).map((role) => ({
                  name: `${role.name}${role.enabled === false ? ' (disabled)' : ''}`,
                  value: role.name,
                }))
              );
            } catch (error) {
              logger.error('Error handling autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName,
              });
              await interaction.respond([]);
            }
          } else if (interaction.commandName === 'app-admin' && focusedOption.name === 'application') {
            try {
              const { getApplicationRoles } = await import('../utils/database.js');
              const roles = await getApplicationRoles(client, interaction.guildId);
              const appName = interaction.options.getString('application', false);

              const filtered = roles.filter((role) =>
                role.name.toLowerCase().startsWith(appName?.toLowerCase() || '')
              );

              await interaction.respond(
                filtered.slice(0, 25).map((role) => ({
                  name: `${role.name}${role.enabled === false ? ' (disabled)' : ''}`,
                  value: role.name,
                }))
              );
            } catch (error) {
              logger.error('Error handling app-admin autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName,
              });
              await interaction.respond([]);
            }
          } else if (interaction.commandName === 'reactroles' && focusedOption.name === 'panel') {
            try {
              const {
                getAllReactionRoleMessages,
                deleteReactionRoleMessage,
              } = await import('../services/reactionRoleService.js');
              const guildId = interaction.guildId;
              const guild = interaction.guild;

              const panels = await getAllReactionRoleMessages(client, guildId);

              if (!panels || panels.length === 0) {
                await interaction.respond([]);
                return;
              }

              const validPanels = [];
              for (const panel of panels) {
                if (!panel.messageId || !panel.channelId) {
                  continue;
                }

                const channel = guild.channels.cache.get(panel.channelId);
                if (!channel) {
                  await deleteReactionRoleMessage(client, guildId, panel.messageId).catch(() => {});
                  continue;
                }

                const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
                if (!msg) {
                  await deleteReactionRoleMessage(client, guildId, panel.messageId).catch(() => {});
                  continue;
                }
                validPanels.push(panel);
              }

              if (validPanels.length === 0) {
                await interaction.respond([]);
                return;
              }

              const choices = await Promise.all(
                validPanels.slice(0, 25).map(async (panel) => {
                  try {
                    const channel = guild.channels.cache.get(panel.channelId);
                    if (!channel) return null;

                    const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
                    if (!msg) return null;

                    const title = msg?.embeds?.[0]?.title ?? 'Untitled Panel';
                    const channelName = channel?.name ?? 'unknown';

                    return {
                      name: `${title} (${channelName})`.substring(0, 100),
                      value: panel.messageId,
                    };
                  } catch {
                    return null;
                  }
                })
              );

              await interaction.respond(choices.filter((c) => c !== null));
            } catch (error) {
              logger.error('Error handling reactroles autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName,
              });
              await interaction.respond([]);
            }
          }
        } else if (interaction.isButton()) {
          if (interaction.customId === 'victim_apply_start') {
            const introEmbed = new EmbedBuilder()
              .setColor(0x2ecc71)
              .setTitle('VICTIM — APPLICATION INTERVIEW')
              .setDescription(
                `Hello **${interaction.user.username}**, welcome to the **VICTIM** recruitment process!\n\n` +
                  `You will be asked **${APPLY_QUESTIONS.length} questions** one by one. Reply with your answer after each question.\n\n` +
                  `Are you ready to begin?`
              );

            const row = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`victim_apply_ready:${interaction.guildId}`)
                .setLabel("Yes, I'm Ready")
                .setStyle(ButtonStyle.Success),
              new ButtonBuilder()
                .setCustomId(`victim_apply_abort:${interaction.guildId}`)
                .setLabel('Cancel')
                .setStyle(ButtonStyle.Danger)
            );

            try {
              await interaction.user.send({ embeds: [introEmbed], components: [row] });
              await interaction.reply({
                content: 'Application started in your DMs!',
                flags: MessageFlags.Ephemeral,
              });
            } catch {
              await interaction.reply({
                content: 'I could not DM you. Please enable DMs from server members and try again.',
                flags: MessageFlags.Ephemeral,
              });
            }
            return;
          }

          if (interaction.customId.startsWith('victim_apply_ready:')) {
            const guildId = interaction.customId.split(':')[1];
            await interaction.update({ components: [] });
            await runDmInterview(client, guildId, interaction.user, interaction.message);
            return;
          }

          if (
            interaction.customId.startsWith('victim_apply_abort:') ||
            interaction.customId.startsWith('victim_apply_cancel:')
          ) {
            const guildId = interaction.customId.split(':')[1];
            client.__pendingSubmissions?.delete(`${interaction.user.id}:${guildId}`);
            if (interaction.customId.startsWith('victim_apply_abort:')) {
              client.__activeApplications?.delete(interaction.user.id);
            }
            await interaction.update({
              content: 'Application cancelled.',
              embeds: [],
              components: [],
            });
            return;
          }

          if (interaction.customId.startsWith('victim_apply_submit:')) {
            const guildId = interaction.customId.split(':')[1];
            const key = `${interaction.user.id}:${guildId}`;
            let pending = client.__pendingSubmissions?.get(key);

            if (!pending) {
              const embedDesc = interaction.message?.embeds?.[0]?.description || '';
              const extractedAnswers = APPLY_QUESTIONS.map((q) => {
                const marker = `**Q${APPLY_QUESTIONS.indexOf(q) + 1}. ${q}**\n`;
                const idx = embedDesc.indexOf(marker);
                if (idx === -1) return 'N/A';
                const after = embedDesc.slice(idx + marker.length);
                const nextQIdx = after.indexOf('\n\n**Q');
                const val = (nextQIdx === -1 ? after : after.slice(0, nextQIdx)).trim();
                return val || 'N/A';
              });

              if (extractedAnswers.some((v) => v !== 'N/A')) {
                pending = {
                  guildId,
                  userId: interaction.user.id,
                  answers: extractedAnswers,
                };
              }
            }

            if (!pending) {
              return interaction.update({
                content: 'No pending application found to submit.',
                embeds: [],
                components: [],
              });
            }

            client.__pendingSubmissions?.delete(key);

            const appId = `${guildId}_${interaction.user.id}_${Date.now()}`;
            const record = {
              app_id: appId,
              guild_id: guildId,
              user_id: interaction.user.id,
              answers_json: JSON.stringify(pending.answers),
              status: 'pending',
              created_at: Date.now(),
              decided_by: null,
              decided_at: null,
            };

            const pool = getDbPool(interaction, client);
            if (pool) {
              try {
                await pool.query(APPLY_TABLE_SQL);
                await pool.query(
                  `INSERT INTO victim_team_applications (app_id, guild_id, user_id, answers_json, status, created_at)
                   VALUES ($1, $2, $3, $4, 'pending', $5)`,
                  [appId, guildId, interaction.user.id, record.answers_json, record.created_at]
                );
              } catch (dbErr) {
                logger.warn('Application DB insert fallback to memory:', dbErr?.message || dbErr);
                getFallbackAppsMap(client).set(appId, record);
              }
            } else {
              getFallbackAppsMap(client).set(appId, record);
            }

            const guild =
              client.guilds.cache.get(guildId) ||
              (await client.guilds.fetch(guildId).catch(() => null));
            const submitChannel = guild?.channels?.cache?.find(
              (c) => c.name === APPLY_SUBMISSIONS_CHANNEL_NAME
            );

            if (submitChannel) {
              const member = await guild.members.fetch(interaction.user.id).catch(() => null);
              const recruiterRole = guild.roles.cache.find(
                (r) => r.name.trim() === APPLY_RECRUITER_ROLE_NAME.trim()
              );
              const recruiterPing = recruiterRole
                ? `<@&${recruiterRole.id}>`
                : APPLY_RECRUITER_ROLE_NAME;

              const fields = APPLY_QUESTIONS.map((q, idx) => ({
                name: `Q${idx + 1}. ${q}`,
                value: String(pending.answers[idx] || 'N/A').slice(0, 1024),
                inline: false,
              }));

              const appEmbed = new EmbedBuilder()
                .setColor(0x2ecc71)
                .setAuthor({
                  name: `${interaction.user.username} (${interaction.user.id})`,
                  iconURL: interaction.user.displayAvatarURL(),
                })
                .setTitle('VICTIM — NEW RECRUITMENT APPLICATION')
                .addFields(
                  { name: 'Applicant', value: `${member || interaction.user}`, inline: false },
                  ...fields
                );

              const decisionRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setCustomId(`apply_accept:${appId}`)
                  .setLabel('Accept')
                  .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                  .setCustomId(`apply_decline:${appId}`)
                  .setLabel('Decline')
                  .setStyle(ButtonStyle.Danger)
              );

              await submitChannel.send({
                content: recruiterPing,
                embeds: [appEmbed],
                components: [decisionRow],
                allowedMentions: recruiterRole ? { roles: [recruiterRole.id] } : undefined,
              });
            }

            const submittedEmbed = new EmbedBuilder()
              .setColor(0x2ecc71)
              .setTitle('APPLICATION SUBMITTED!')
              .setDescription(
                'Your application has been sent to **VICTIM** recruiters for review.\n' +
                  'You will receive a DM here once a decision has been made!'
              );

            await interaction.update({
              embeds: [submittedEmbed],
              components: [],
            });
            return;
          }

          if (
            interaction.customId.startsWith('apply_accept:') ||
            interaction.customId.startsWith('apply_decline:')
          ) {
            const isAccept = interaction.customId.startsWith('apply_accept:');
            const appId = interaction.customId.split(':')[1];

            const hasRecruiterRole = interaction.member?.roles?.cache?.some(
              (r) => r.name === APPLY_RECRUITER_ROLE_NAME
            );
            if (!hasRecruiterRole) {
              return interaction.reply({
                content: `Only **${APPLY_RECRUITER_ROLE_NAME}** can accept or decline applications.`,
                flags: MessageFlags.Ephemeral,
              });
            }

            const fallbackMap = getFallbackAppsMap(client);
            let row = fallbackMap.get(appId) || null;
            const pool = getDbPool(interaction, client);

            if (!row && pool) {
              try {
                await pool.query(APPLY_TABLE_SQL);
                const res = await pool.query(
                  `SELECT * FROM victim_team_applications WHERE app_id = $1`,
                  [appId]
                );
                row = res.rows?.[0] || null;
              } catch (dbErr) {
                logger.warn('Application DB read fallback:', dbErr?.message || dbErr);
              }
            }

            if (!row) {
              const parts = appId.split('_');
              const parsedUserId = parts.length >= 3 ? parts[parts.length - 2] : null;
              const applicantField = interaction.message?.embeds?.[0]?.fields?.find(
                (f) => f.name === 'Applicant'
              );
              const mentionMatch = applicantField?.value?.match(/<@!?(\d+)>/);
              const fallbackUserId = parsedUserId || mentionMatch?.[1];
              if (fallbackUserId) {
                row = {
                  app_id: appId,
                  guild_id: interaction.guildId,
                  user_id: fallbackUserId,
                  status: 'pending',
                };
              }
            }

            if (!row) {
              return interaction.reply({
                content: 'Application record not found.',
                flags: MessageFlags.Ephemeral,
              });
            }
            if (row.status !== 'pending') {
              return interaction.reply({
                content: `This application has already been **${row.status}**.`,
                flags: MessageFlags.Ephemeral,
              });
            }

            const now = Date.now();
            const nextStatus = isAccept ? 'accepted' : 'declined';
            row.status = nextStatus;
            row.decided_by = interaction.user.id;
            row.decided_at = now;
            fallbackMap.set(appId, row);

            if (pool) {
              try {
                await pool.query(
                  `UPDATE victim_team_applications
                   SET status = $1, decided_by = $2, decided_at = $3
                   WHERE app_id = $4`,
                  [nextStatus, interaction.user.id, now, appId]
                );
              } catch (dbErr) {
                logger.warn('Application DB update skipped (fallback active):', dbErr?.message || dbErr);
              }
            }

            const targetMember = await interaction.guild.members
              .fetch(row.user_id)
              .catch(() => null);
            const applicantUser = await client.users.fetch(row.user_id).catch(() => null);
            const applicantName =
              applicantUser?.username || targetMember?.user?.username || 'Member';
            const teamRole = interaction.guild.roles.cache.find(
              (r) => r.name === APPLY_TEAM_ROLE_NAME
            );
            const roleMention = teamRole ? `<@&${teamRole.id}>` : APPLY_TEAM_ROLE_NAME;

            let newNick = `${APPLY_NICK_PREFIX}${applicantName}`;
            if (isAccept && targetMember) {
              if (teamRole) {
                await targetMember.roles
                  .add(teamRole, `Accepted into VICTIM by ${interaction.user.tag}`)
                  .catch(() => {});
              }

              const baseName = (targetMember.displayName || applicantName)
                .replace(/^(VM|V8)\s*\|\s*/i, '')
                .trim();
              newNick = `${APPLY_NICK_PREFIX}${baseName}`.slice(0, 32);
              await targetMember
                .setNickname(newNick, `VICTIM recruitment accepted by ${interaction.user.tag}`)
                .catch(() => {});
            }

            const origEmbed = interaction.message.embeds?.[0];
            const updatedEmbed = origEmbed
              ? EmbedBuilder.from(origEmbed)
                  .setColor(isAccept ? 0x2ecc71 : 0xe74c3c)
                  .addFields({
                    name: 'Decision',
                    value: isAccept
                      ? `Accepted by ${interaction.user}`
                      : `Declined by ${interaction.user}`,
                    inline: false,
                  })
              : null;

            await interaction.update({
              embeds: updatedEmbed ? [updatedEmbed] : interaction.message.embeds,
              components: [],
            });

            if (applicantUser) {
              try {
                if (isAccept) {
                  const dmEmbed = new EmbedBuilder()
                    .setColor(0x2ecc71)
                    .setTitle('WELCOME TO VICTIM — APPLICATION ACCEPTED!')
                    .setDescription(
                      `Congratulations **${applicantName}**, your application to join **VICTIM** has been **Accepted**.\n\n` +
                        `Your server nickname has been updated to **${newNick}** and you have been given the **${APPLY_TEAM_ROLE_NAME}** role.\n\n` +
                        `**VICTIM Instructions**\n` +
                        `• Join VC on time whenever war or scrim announcements are posted.\n` +
                        `• Always follow the War IGL callouts during matches.\n` +
                        `• Maintain discipline and respect all members & management.\n\n` +
                        `**Unlocked Bot Commands**\n` +
                        `You now have access to the following VICTIM commands:\n` +
                        `• \`/inactive\` — Submit a Leave of Absence (LOA) request when you can't play.\n` +
                        `• \`/points_lb\` — Check the weekly points & promotion leaderboard.`
                    )
                    .addFields({
                      name: 'Accepted By',
                      value: interaction.user.username,
                      inline: false,
                    });

                  await applicantUser.send({ embeds: [dmEmbed] });
                } else {
                  const rejectEmbed = new EmbedBuilder()
                    .setColor(0xe74c3c)
                    .setTitle('VICTIM — APPLICATION DECLINED')
                    .setDescription(
                      `Hello **${applicantName}**, your application to join **VICTIM** has been **Declined** by management.\n\n` +
                        `You can apply again later or create a ticket if you need more details.`
                    )
                    .addFields({
                      name: 'Reviewed By',
                      value: interaction.user.username,
                      inline: false,
                    });

                  await applicantUser.send({ embeds: [rejectEmbed] });
                }
              } catch {}
            }

            if (isAccept) {
              const resultsChannel = interaction.guild.channels.cache.find(
                (c) => c.name === APPLY_RESULTS_CHANNEL_NAME
              );
              if (resultsChannel) {
                const avatarUrl =
                  applicantUser?.displayAvatarURL() || targetMember?.user?.displayAvatarURL();
                const resultEmbed = new EmbedBuilder()
                  .setColor(0x2ecc71)
                  .setTitle('NEW MEMBER\nRECRUITED — VICTIM')
                  .setDescription(`**${newNick}** has been officially recruited into **VICTIM**!`)
                  .addFields(
                    {
                      name: 'Recruited Member',
                      value: `${targetMember || applicantUser || newNick}`,
                      inline: false,
                    },
                    { name: 'Recruited By', value: `${interaction.user}`, inline: false },
                    { name: 'Role Assigned', value: roleMention, inline: false }
                  );

                if (avatarUrl) {
                  resultEmbed.setThumbnail(avatarUrl);
                }

                await resultsChannel.send({
                  content: `Welcome **${newNick}** to **VICTIM**!`,
                  embeds: [resultEmbed],
                });
              }
            }

            return;
          }

          if (
            interaction.customId.startsWith('inactive_accept:') ||
            interaction.customId.startsWith('inactive_decline:')
          ) {
            const isAccept = interaction.customId.startsWith('inactive_accept:');
            const requestId = interaction.customId.split(':')[1];

            const hasStaffRole = interaction.member?.roles?.cache?.some((r) =>
              LOA_STAFF_ROLES.includes(r.name)
            );
            if (!hasStaffRole) {
              return interaction.reply({
                content: `Only **${LOA_STAFF_ROLES.join(', ')}** can review LOA requests.`,
                flags: MessageFlags.Ephemeral,
              });
            }

            const fallbackInactiveMap = getFallbackInactiveMap(client);
            let row = fallbackInactiveMap.get(requestId) || null;
            const pool = getDbPool(interaction, client);

            if (!row && pool) {
              try {
                await pool.query(LOA_TABLE_SQL);
                const res = await pool.query(
                  `SELECT * FROM victim_inactive_requests WHERE request_id = $1`,
                  [requestId]
                );
                row = res.rows?.[0] || null;
              } catch (dbErr) {
                logger.warn('LOA DB read fallback:', dbErr?.message || dbErr);
              }
            }

            if (!row) {
              const fields = interaction.message?.embeds?.[0]?.fields || [];
              const memberField = fields.find((f) => f.name === 'Member');
              const durationField = fields.find((f) => f.name === 'Duration');
              const reasonField = fields.find((f) => f.name === 'Reason');
              const mentionMatch = memberField?.value?.match(/<@!?(\d+)>|`(\d+)`/);
              const parts = requestId.split('_');
              const parsedUserId = parts.length >= 3 ? parts[parts.length - 2] : null;
              const fallbackUserId = mentionMatch?.[1] || mentionMatch?.[2] || parsedUserId;

              if (fallbackUserId) {
                row = {
                  request_id: requestId,
                  guild_id: interaction.guildId,
                  channel_id: interaction.channelId,
                  message_id: interaction.message?.id || null,
                  user_id: fallbackUserId,
                  duration_text: durationField?.value || 'N/A',
                  duration_ms: 0,
                  reason: reasonField?.value || 'N/A',
                  status: 'pending',
                };
              }
            }

            if (!row) {
              return interaction.reply({
                content: 'LOA request record not found.',
                flags: MessageFlags.Ephemeral,
              });
            }
            if (row.status !== 'pending') {
              return interaction.reply({
                content: `This request has already been **${row.status}**.`,
                flags: MessageFlags.Ephemeral,
              });
            }

            const now = Date.now();
            const durationMs = Number(row.duration_ms) || 0;
            const expiresAt = isAccept && durationMs > 0 ? now + durationMs : null;

            row.status = isAccept ? 'accepted' : 'declined';
            row.decided_by = interaction.user.id;
            row.decided_at = now;
            row.expires_at = expiresAt;
            fallbackInactiveMap.set(requestId, row);

            if (pool) {
              try {
                await pool.query(
                  `UPDATE victim_inactive_requests
                   SET status = $1, decided_by = $2, decided_at = $3, expires_at = $4
                   WHERE request_id = $5`,
                  [row.status, interaction.user.id, now, expiresAt, requestId]
                );
              } catch (dbErr) {
                logger.warn('LOA DB update skipped (fallback active):', dbErr?.message || dbErr);
              }
            }

            let roleNote = '';
            const targetMember = await interaction.guild.members
              .fetch(row.user_id)
              .catch(() => null);
            const applicantUser = await client.users.fetch(row.user_id).catch(() => null);
            const applicantName =
              applicantUser?.username || targetMember?.user?.username || 'Member';

            if (isAccept && targetMember) {
              const leaveRole = interaction.guild.roles.cache.find(
                (r) => r.name === LOA_LEAVE_ROLE_NAME
              );
              if (leaveRole) {
                await targetMember.roles
                  .add(leaveRole, `Approved LOA by ${interaction.user.tag}`)
                  .catch(() => {
                    roleNote = ` • Could not assign **${LOA_LEAVE_ROLE_NAME}** role`;
                  });
              } else {
                roleNote = ` • Role **${LOA_LEAVE_ROLE_NAME}** not found`;
              }
            }

            const origEmbed = interaction.message.embeds?.[0];
            const updatedEmbed = origEmbed
              ? EmbedBuilder.from(origEmbed)
                  .setColor(isAccept ? 0x2ecc71 : 0xe74c3c)
                  .spliceFields(3, 1, {
                    name: 'Status',
                    value: isAccept
                      ? `Accepted by ${interaction.user}${roleNote}`
                      : `Declined by ${interaction.user}`,
                    inline: false,
                  })
              : null;

            await interaction.update({
              embeds: updatedEmbed ? [updatedEmbed] : interaction.message.embeds,
              components: [],
            });

            if (applicantUser) {
              try {
                if (isAccept) {
                  const dmEmbed = new EmbedBuilder()
                    .setColor(0x2ecc71)
                    .setTitle('VICTIM — INACTIVE REQUEST APPROVED')
                    .setDescription(
                      `Hello **${applicantName}**, your Leave of Absence (LOA) request has been **Approved** by management.\n\n` +
                        `You have been assigned the **${LOA_LEAVE_ROLE_NAME}** role for the duration of your leave. Take care and let us know once you are back!`
                    )
                    .addFields(
                      { name: 'Duration', value: String(row.duration_text || 'N/A'), inline: false },
                      { name: 'Approved By', value: interaction.user.username, inline: false },
                      { name: 'Reason', value: String(row.reason || 'N/A'), inline: false }
                    );
                  await applicantUser.send({ embeds: [dmEmbed] });
                } else {
                  const dmEmbed = new EmbedBuilder()
                    .setColor(0xe74c3c)
                    .setTitle('VICTIM — INACTIVE REQUEST DECLINED')
                    .setDescription(
                      `Hello **${applicantName}**, your Leave of Absence (LOA) request has been **Declined** by management.\n\n` +
                        `If you have an urgent situation or need further clarification, please create a ticket in the server.`
                    )
                    .addFields(
                      {
                        name: 'Requested Duration',
                        value: String(row.duration_text || 'N/A'),
                        inline: false,
                      },
                      { name: 'Reviewed By', value: interaction.user.username, inline: false },
                      { name: 'Reason', value: String(row.reason || 'N/A'), inline: false }
                    );
                  await applicantUser.send({ embeds: [dmEmbed] });
                }
              } catch {}
            }

            return;
          }

          if (interaction.customId.startsWith('shared_todo_')) {
            const parts = interaction.customId.split('_');
            const buttonType = parts.slice(0, 3).join('_');
            const listId = parts[3];
            const button = client.buttons.get(buttonType);

            if (button) {
              try {
                await button.execute(interaction, client, [listId]);
              } catch (error) {
                await handleInteractionError(
                  interaction,
                  error,
                  withTraceContext(
                    {
                      type: 'button',
                      customId: interaction.customId,
                      handler: 'todo',
                    },
                    interactionTraceContext
                  )
                );
              }
            } else {
              throw createError(
                `No button handler found for ${buttonType}`,
                ErrorTypes.CONFIGURATION,
                'This button is not available.',
                withTraceContext({ buttonType }, interactionTraceContext)
              );
            }
            return;
          }

          const [customId, ...args] = interaction.customId.split(':');
          const button = client.buttons.get(customId);

          if (!button) {
            if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) {
              return;
            }

            throw createError(
              `No button handler found for ${customId}`,
              ErrorTypes.CONFIGURATION,
              'This button is not available.',
              withTraceContext({ customId }, interactionTraceContext)
            );
          }

          try {
            await button.execute(interaction, client, args);
          } catch (error) {
            await handleInteractionError(
              interaction,
              error,
              withTraceContext(
                {
                  type: 'button',
                  customId: interaction.customId,
                  handler: 'general',
                },
                interactionTraceContext
              )
            );
          }
        } else if (interaction.isStringSelectMenu()) {
          const [, ...args] = interaction.customId.split(':');
          await handleSelectMenuWithArgs(interaction, client, args, interactionTraceContext);
        } else if (interaction.isModalSubmit()) {
          if (interaction.customId.startsWith('app_modal_')) {
            try {
              await handleApplicationModal(interaction);
            } catch (error) {
              await handleInteractionError(
                interaction,
                error,
                withTraceContext(
                  {
                    type: 'modal',
                    customId: interaction.customId,
                    handler: 'application',
                  },
                  interactionTraceContext
                )
              );
            }
            return;
          }

          if (
            interaction.customId.startsWith('app_review_') ||
            interaction.customId.startsWith('jtc_') ||
            interaction.customId.startsWith('config_wizard_modal:') ||
            interaction.customId.startsWith('log_dash_channel_modal:') ||
            interaction.customId.startsWith('log_dash_filter_modal:')
          ) {
            logger.debug(`Skipping modal handler lookup for inline-awaited modal: ${interaction.customId}`, {
              event: 'interaction.modal.inline_skipped',
              traceId: interactionTraceContext.traceId,
            });
            return;
          }

          const [customId, ...args] = interaction.customId.split(':');
          const modal = client.modals.get(customId);

          if (!modal) {
            if (!interaction.customId.includes(':')) {
              return;
            }

            throw createError(
              `No modal handler found for ${customId}`,
              ErrorTypes.CONFIGURATION,
              'This form is not available.',
              withTraceContext({ customId }, interactionTraceContext)
            );
          }

          try {
            await modal.execute(interaction, client, args);
          } catch (error) {
            await handleInteractionError(
              interaction,
              error,
              withTraceContext(
                {
                  type: 'modal',
                  customId: interaction.customId,
                  handler: 'general',
                },
                interactionTraceContext
              )
            );
          }
        }
      } catch (error) {
        logger.error('Unhandled error in interactionCreate:', {
          event: 'interaction.unhandled_error',
          errorCode: ErrorCodes.INTERACTION_UNHANDLED,
          error,
          traceId: interactionTraceContext.traceId,
          interactionId: interaction.id,
          guildId: interaction.guildId,
          userId: interaction.user?.id,
        });

        try {
          await handleInteractionError(
            interaction,
            error,
            withTraceContext(
              {
                type: 'interaction',
                commandName: interaction.commandName,
                customId: interaction.customId,
                source: 'interactionCreate.unhandled',
              },
              interactionTraceContext
            )
          );
        } catch (replyError) {
          logger.error('Failed to send fallback error response:', {
            event: 'interaction.error_response_failed',
            errorCode: ErrorCodes.INTERACTION_RESPONSE_FAILED,
            error: replyError,
            traceId: interactionTraceContext.traceId,
          });
        }
      }
    });
  },
};
