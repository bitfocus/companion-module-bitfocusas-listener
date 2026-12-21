import { combineRgb } from '@companion-module/base'
import type { ModuleInstance } from './main.js'
import { diskDisplayName } from './variables.js'

function thresholdOptions(label: string, defaultValue: number) {
	return [
		{
			type: 'number' as const,
			id: 'threshold',
			label,
			default: defaultValue,
			min: 0,
			max: 100,
		},
	]
}

export function UpdateFeedbacks(self: ModuleInstance): void {
	const diskChoices = self.state.disks.map((d) => ({ id: d.path, label: diskDisplayName(d.path) }))

	self.setFeedbackDefinitions({
		cpu_above: {
			type: 'boolean',
			name: 'CPU Usage Above Threshold',
			description: 'True when Listener CPU usage % is above the threshold',
			defaultStyle: {
				bgcolor: combineRgb(200, 0, 0),
				color: combineRgb(255, 255, 255),
			},
			options: thresholdOptions('CPU %', 80),
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				return self.state.cpu !== null && self.state.cpu > threshold
			},
		},
		mem_percent_above: {
			type: 'boolean',
			name: 'Memory Usage Above Threshold',
			description: 'True when used memory percentage is above the threshold',
			defaultStyle: {
				bgcolor: combineRgb(200, 100, 0),
				color: combineRgb(255, 255, 255),
			},
			options: thresholdOptions('Memory %', 80),
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				return self.state.memPercent !== null && self.state.memPercent > threshold
			},
		},
		disk_used_above: {
			type: 'boolean',
			name: 'Disk Usage Above Threshold',
			description: 'True when the used space on a disk is above the threshold',
			defaultStyle: {
				bgcolor: combineRgb(200, 0, 0),
				color: combineRgb(255, 255, 255),
			},
			options: [
				{
					type: 'dropdown',
					id: 'disk',
					label: 'Disk',
					choices: diskChoices,
					default: diskChoices[0]?.id ?? '/',
					// Keeps a saved disk selectable while it is unplugged
					allowCustom: true,
				},
				...thresholdOptions('Used %', 90),
			],
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				const disk = self.state.disks.find((d) => d.path === feedback.options.disk)
				return disk !== undefined && disk.usedPercent > threshold
			},
		},
		processes_above: {
			type: 'boolean',
			name: 'Process Count Above Threshold',
			description: 'True when the Listener process count is above the threshold',
			defaultStyle: {
				bgcolor: combineRgb(0, 100, 200),
				color: combineRgb(255, 255, 255),
			},
			options: thresholdOptions('Processes', 200),
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				return self.state.processes !== null && self.state.processes > threshold
			},
		},
		mouse_x_above: {
			type: 'boolean',
			name: 'Mouse X Position Above Threshold',
			description: 'True when mouse X is above the threshold (from Get Mouse Position or subscription)',
			defaultStyle: {
				bgcolor: combineRgb(0, 150, 0),
				color: combineRgb(255, 255, 255),
			},
			options: thresholdOptions('X', 500),
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				return self.state.mouseX !== null && self.state.mouseX > threshold
			},
		},
		mouse_y_above: {
			type: 'boolean',
			name: 'Mouse Y Position Above Threshold',
			description: 'True when mouse Y is above the threshold (from Get Mouse Position or subscription)',
			defaultStyle: {
				bgcolor: combineRgb(0, 150, 0),
				color: combineRgb(255, 255, 255),
			},
			options: thresholdOptions('Y', 500),
			callback: (feedback) => {
				const threshold = Number(feedback.options.threshold)
				return self.state.mouseY !== null && self.state.mouseY > threshold
			},
		},
	})
}
