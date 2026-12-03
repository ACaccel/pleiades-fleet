/**
 * `/traffic overview`: the server's member activity in the visible channels,
 * from one archive scan. Text-channel threads fold into their channel in the
 * channel ranking; forum posts stand alone.
 */
import { dailyAverage, heroOf, tCount, trendOf } from './activity-common';
import { busiestTile, heatmapOf, retentionTiles } from './activity-sections';
import {
  formatCount,
  formatPercent,
  renderOverviewDashboard,
  type StatTile,
  type OverviewDashboard,
} from './dashboard';
import { rangeLabel } from './labels';
import { channelRecordsOf, memberName } from './names';
import { channelColumn, channelRow, memberColumn, topMessages } from './rankings';
import { altRankingOf, rankingAlt, summaryAlt } from './alt-text';
import { dashboardReply } from './reply';
import { failed, type TrafficContext, type TrafficOutcome } from './run';
import { contentSection, serverInteractions } from './server-sections';

const K = 'replies:traffic';
const TOP_MESSAGES = 3;

export const buildOverviewReport = async (context: TrafficContext): Promise<TrafficOutcome> => {
  const { t, period, options, guild } = context;
  const result = await context.repos.archiveStats.activity({
    window: period.window,
    previousWindow: period.previous,
    scope: { channelIds: [...context.visible] },
    timeZone: period.timeZone,
    sections: {
      summary: {},
      trend: { granularity: period.granularity },
      heatmap: {},
      channels: { limit: options.topN },
      authors: { limit: options.topN },
      reactions: { limit: 1 },
      retention: {},
      topMessages: { limit: TOP_MESSAGES },
    },
  });
  if (!result.ok) return failed(result.error);
  const report = result.value;
  const { summary, authors } = report;
  if (summary.messages === 0) return { kind: 'notice', key: `${K}.no_data` };
  const previous = summary.previousMessages;
  const records = channelRecordsOf(context.records);

  const top = authors.rows[0];
  const topShare: StatTile = {
    label: t(`${K}.top_share`),
    flex: 1.1,
    value: top === undefined ? '—' : formatPercent(top.messages, authors.total, 1),
    ...(top === undefined
      ? {}
      : {
          sub: tCount(t, `${K}.top_share_sub`, top.messages, {
            name: memberName(guild, top.userId, top, t(`${K}.unknown_member`)),
          }),
        }),
  };
  const heatmap = heatmapOf(t, period, report.heatmap);
  const model: OverviewDashboard = {
    hero: heroOf(t, summary.messages, previous, [
      dailyAverage(t, summary.messages, period),
      { label: t(`${K}.active_members`), value: formatCount(summary.activeMembers) },
      { label: t(`${K}.active_channels`), value: formatCount(summary.activeChannels) },
    ]),
    tileRows: [
      retentionTiles(t, report.retention),
      [topShare, busiestTile(t, period, report.trend.current)],
    ],
    trend: trendOf(t, period, report.trend.current, report.trend.previous),
    interactions: await serverInteractions(context, summary, report.reactions),
    content: contentSection(t, summary),
    members: memberColumn(context, `${K}.members_title`, authors),
    channels: channelColumn(context, `${K}.channels_title`, report.channels, (row) =>
      channelRow(context, records, row),
    ),
    ...(heatmap === undefined ? {} : { heatmap }),
  };
  const images = renderOverviewDashboard(model);
  const hot = topMessages(context, report.topMessages);
  const range = rangeLabel(t, period.range);
  return dashboardReply(
    {
      title: t(`${K}.overview.title`, { guild: guild.name, range }),
      image: images.summary,
      imageAlt: summaryAlt(t, range, model.hero, model.trend),
      details: {
        image: images.details,
        alt: rankingAlt(t, [altRankingOf(model.members), altRankingOf(model.channels)]),
      },
      ...(hot === undefined ? {} : { hot }),
    },
    t,
  );
};
