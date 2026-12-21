import type { CompanionVariableDefinition, CompanionVariableValues } from '@companion-module/base'
import type { ModuleInstance } from './main.js'

export const VariableIds = {
	MouseX: 'mouse_x',
	MouseY: 'mouse_y',
	Cpu: 'cpu',
	MaxCpu: 'max_cpu',
	Mem: 'mem',
	MaxMem: 'max_mem',
	MemPercent: 'mem_percent',
	Processes: 'processes',
} as const

export interface DiskInfo {
	path: string
	total: number
	used: number
	free: number
	usedPercent: number
}

export interface ListenerState {
	mouseX: number | null
	mouseY: number | null
	cpu: number | null
	maxCpu: number | null
	mem: number | null
	maxMem: number | null
	memPercent: number | null
	processes: number | null
	disks: DiskInfo[]
}

export function createEmptyState(): ListenerState {
	return {
		mouseX: null,
		mouseY: null,
		cpu: null,
		maxCpu: null,
		mem: null,
		maxMem: null,
		memPercent: null,
		processes: null,
		disks: [],
	}
}

export function UpdateVariableDefinitions(self: ModuleInstance): void {
	const definitions: CompanionVariableDefinition[] = [
		{ variableId: VariableIds.MouseX, name: 'Mouse X' },
		{ variableId: VariableIds.MouseY, name: 'Mouse Y' },
		{ variableId: VariableIds.Cpu, name: 'CPU Usage %' },
		{ variableId: VariableIds.MaxCpu, name: 'Max Core CPU Usage %' },
		{ variableId: VariableIds.Mem, name: 'Memory Used (bytes)' },
		{ variableId: VariableIds.MaxMem, name: 'Memory Total (bytes)' },
		{ variableId: VariableIds.MemPercent, name: 'Memory Used %' },
		{ variableId: VariableIds.Processes, name: 'Process Count' },
	]

	for (const { disk, id } of diskVariableIds(self.state.disks)) {
		const label = diskDisplayName(disk.path)
		definitions.push(
			{ variableId: `${id}_path`, name: `Disk ${label}: Path` },
			{ variableId: `${id}_free`, name: `Disk ${label}: Free (bytes)` },
			{ variableId: `${id}_used`, name: `Disk ${label}: Used (bytes)` },
			{ variableId: `${id}_total`, name: `Disk ${label}: Total (bytes)` },
			{ variableId: `${id}_free_gb`, name: `Disk ${label}: Free (GB)` },
			{ variableId: `${id}_used_gb`, name: `Disk ${label}: Used (GB)` },
			{ variableId: `${id}_total_gb`, name: `Disk ${label}: Total (GB)` },
			{ variableId: `${id}_used_percent`, name: `Disk ${label}: Used %` },
		)
	}

	self.setVariableDefinitions(definitions)
	self.setVariableValues(stateToVariableValues(self.state))
}

export function stateToVariableValues(state: ListenerState): CompanionVariableValues {
	const values: CompanionVariableValues = {
		[VariableIds.MouseX]: formatNumber(state.mouseX),
		[VariableIds.MouseY]: formatNumber(state.mouseY),
		[VariableIds.Cpu]: formatNumber(state.cpu, 1),
		[VariableIds.MaxCpu]: formatNumber(state.maxCpu, 1),
		[VariableIds.Mem]: formatNumber(state.mem, 0),
		[VariableIds.MaxMem]: formatNumber(state.maxMem, 0),
		[VariableIds.MemPercent]: formatNumber(state.memPercent, 1),
		[VariableIds.Processes]: formatNumber(state.processes, 0),
	}

	for (const { disk, id } of diskVariableIds(state.disks)) {
		values[`${id}_path`] = disk.path
		values[`${id}_free`] = formatNumber(disk.free, 0)
		values[`${id}_used`] = formatNumber(disk.used, 0)
		values[`${id}_total`] = formatNumber(disk.total, 0)
		values[`${id}_free_gb`] = formatNumber(disk.free / BYTES_PER_GB, 1)
		values[`${id}_used_gb`] = formatNumber(disk.used / BYTES_PER_GB, 1)
		values[`${id}_total_gb`] = formatNumber(disk.total / BYTES_PER_GB, 1)
		values[`${id}_used_percent`] = formatNumber(disk.usedPercent, 1)
	}

	return values
}

// Decimal GB, matching how macOS Finder and drive vendors report capacity
const BYTES_PER_GB = 1e9

/**
 * Variable id prefix for each disk, derived from its path: `/` → `disk_root`, `C:\` → `disk_c`,
 * `/Volumes/Media SSD` → `disk_media_ssd`. Ids that collide get a numeric suffix, in list order.
 */
export function diskVariableIds(disks: DiskInfo[]): { disk: DiskInfo; id: string }[] {
	const used = new Set<string>()
	return disks.map((disk) => {
		const slug =
			diskDisplayName(disk.path)
				.toLowerCase()
				.replace(/[^a-z0-9_]+/g, '_')
				.replace(/^_+|_+$/g, '') || 'root'
		const base = `disk_${slug}`
		let id = base
		for (let n = 2; used.has(id); n++) id = `${base}_${n}`
		used.add(id)
		return { disk, id }
	})
}

/** Short name for a disk: the volume name on macOS, `C:` on Windows, `/` for the root. */
export function diskDisplayName(path: string): string {
	if (path === '/') return '/'
	const trimmed = path.replace(/^\/Volumes\//, '').replace(/[\\/]+$/, '')
	return trimmed || path
}

/** Identifies the set of disks, so definitions are only rebuilt when a disk appears or goes away. */
export function diskSetKey(disks: DiskInfo[]): string {
	return JSON.stringify(disks.map((d) => d.path))
}

export function applyMousePosition(state: ListenerState, x: unknown, y: unknown): boolean {
	const nextX = toNumber(x)
	const nextY = toNumber(y)
	if (nextX === null || nextY === null) return false
	if (state.mouseX === nextX && state.mouseY === nextY) return false
	state.mouseX = nextX
	state.mouseY = nextY
	return true
}

export function applySysInfo(
	state: ListenerState,
	msg: { cpu?: unknown; maxCPU?: unknown; mem?: unknown; maxMem?: unknown; processes?: unknown; disks?: unknown },
): boolean {
	const cpu = toNumber(msg.cpu)
	const maxCpu = toNumber(msg.maxCPU)
	const mem = toNumber(msg.mem)
	const maxMem = toNumber(msg.maxMem)
	const processes = toNumber(msg.processes)
	const disks = parseDisks(msg.disks)

	const memPercent = mem !== null && maxMem !== null && maxMem > 0 ? (mem / maxMem) * 100 : null

	const unchanged =
		state.cpu === cpu &&
		state.maxCpu === maxCpu &&
		state.mem === mem &&
		state.maxMem === maxMem &&
		state.memPercent === memPercent &&
		state.processes === processes &&
		disksEqual(state.disks, disks)

	if (unchanged) return false

	state.cpu = cpu
	state.maxCpu = maxCpu
	state.mem = mem
	state.maxMem = maxMem
	state.memPercent = memPercent
	state.processes = processes
	state.disks = disks
	return true
}

/** Older Listeners send no `disks`, which gives an empty list. */
export function parseDisks(value: unknown): DiskInfo[] {
	if (!Array.isArray(value)) return []
	const disks: DiskInfo[] = []
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) continue
		const d = entry as Record<string, unknown>
		if (typeof d.path !== 'string' || d.path === '') continue
		const total = toNumber(d.total)
		const used = toNumber(d.used)
		const free = toNumber(d.free)
		if (total === null || used === null || free === null) continue
		const usedPercent = toNumber(d.usedPercent) ?? (total > 0 ? (used / total) * 100 : 0)
		disks.push({ path: d.path, total, used, free, usedPercent })
	}
	return disks
}

function disksEqual(a: DiskInfo[], b: DiskInfo[]): boolean {
	return (
		a.length === b.length &&
		a.every(
			(d, i) =>
				d.path === b[i].path &&
				d.total === b[i].total &&
				d.used === b[i].used &&
				d.free === b[i].free &&
				d.usedPercent === b[i].usedPercent,
		)
	)
}

function toNumber(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value)
		if (Number.isFinite(parsed)) return parsed
	}
	return null
}

function formatNumber(value: number | null, digits?: number): string {
	if (value === null) return ''
	if (digits === undefined) return String(value)
	return value.toFixed(digits)
}
