import { CircleAlert, CircleCheck, Download, Play, RotateCw, Square, TriangleAlert } from '@lucide/vue'

export const EVENT_ICONS = {
  'start': Play,
  'exit': Square,
  'crash': CircleAlert,
  'forced-restart': RotateCw,
  'unhealthy': TriangleAlert,
  'recovered': CircleCheck,
  'deploy': Download,
} as const
