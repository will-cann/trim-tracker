import type { HomeWidgetId } from '../../../../shared/workspace';
import type { WidgetDefinition, WidgetGroup } from '../types';
import { floweringTimeline, hotSpots, roomHealth, upcomingFlips, watchList } from './grow';
import { harvestPipeline, trimThroughput, yieldByStrain } from './harvest';
import { ordersInFlight, suppliesLow, today } from './operations';
import { aiCredits, metrc, packagesOnHand, recentConversations } from './account';

/**
 * Every widget the home can show. Access comes from `availableHomeWidgets`
 * in shared/workspace.ts (the same rules as the sidebar), data from existing
 * endpoints only. Dry rooms is deliberately absent: there is no RH / sensor
 * source to read.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const WIDGETS: Record<HomeWidgetId, WidgetDefinition<any>> = {
    'today': today,
    'harvest-pipeline': harvestPipeline,
    'room-health': roomHealth,
    'flowering-timeline': floweringTimeline,
    'trim-throughput': trimThroughput,
    'metrc': metrc,
    'watch-list': watchList,
    'packages': packagesOnHand,
    'upcoming-flips': upcomingFlips,
    'hot-spots': hotSpots,
    'yield-by-strain': yieldByStrain,
    'supplies-low': suppliesLow,
    'orders-in-flight': ordersInFlight,
    'ai-credits': aiCredits,
    'recent-conversations': recentConversations,
};

export const WIDGET_GROUPS: readonly WidgetGroup[] = ['Grow', 'Harvest & trim', 'Operations', 'Compliance & account'];
