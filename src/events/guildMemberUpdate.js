import { Events } from 'discord.js';
import { logEvent, EVENT_TYPES } from '../services/loggingService.js';
import { logger } from '../utils/logger.js';

const PREFIX = 'VM | ';
const TEAM_ROLE_NAME = '[+] VICTIM';
const TEAM_ROLE_ID = ''; // Optional: Role ID daal doge toh aur reliable rahega

export default {
  name: Events.GuildMemberUpdate,
  once: false,

  async execute(oldMember, newMember) {
    try {
      if (!newMember.guild) return;

      // 1. Auto nickname on [+] VICTIM role add/remove
      const role =
        (TEAM_ROLE_ID && newMember.guild.roles.cache.get(TEAM_ROLE_ID)) ||
        newMember.guild.roles.cache.find((r) => r.name === TEAM_ROLE_NAME);

      if (role) {
        const hadRole = oldMember.roles.cache.has(role.id);
        const hasRole = newMember.roles.cache.has(role.id);

        if (!hadRole && hasRole) {
          const currentName = newMember.displayName;
          if (!currentName.startsWith(PREFIX)) {
            const newNick = `${PREFIX}${currentName}`.slice(0, 32);
            await newMember.setNickname(newNick, 'Auto nickname: Team role added').catch((err) => {
              logger.warn(`[AutoNick] Failed to add prefix for ${newMember.user.tag}: ${err.message}`);
            });
          }
        } else if (hadRole && !hasRole) {
          const currentName = newMember.displayName;
          if (currentName.startsWith(PREFIX)) {
            const cleanNick = currentName.slice(PREFIX.length).trim() || null;
            await newMember.setNickname(cleanNick, 'Auto nickname: Team role removed').catch((err) => {
              logger.warn(`[AutoNick] Failed to remove prefix for ${newMember.user.tag}: ${err.message}`);
            });
          }
        }
      }

      // 2. Existing nickname change logging (return hata diya taaki role/nick dono log hon)
      if (oldMember.nickname !== newMember.nickname) {
        await logEvent({
          client: newMember.client,
          guildId: newMember.guild.id,
          eventType: EVENT_TYPES.MEMBER_NAME_CHANGE,
          data: {
            title: 'Nickname changed',
            lines: [
              `**User:** ${newMember.user.toString()} (${newMember.user.tag})`,
              `**ID:** \`${newMember.user.id}\``,
              `**Before:** ${oldMember.nickname || '*(no nickname)*'}`,
              `**After:** ${newMember.nickname || '*(no nickname)*'}`,
            ],
            thumbnail: newMember.user.displayAvatarURL({ dynamic: true }),
            userId: newMember.user.id,
          },
        });
      }
    } catch (error) {
      logger.error('Error in guildMemberUpdate event:', error);
    }
  },
};
