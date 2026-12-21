import { InstanceBase, runEntrypoint, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { WebSocket } from 'ws'
import { GetConfigFields, type ModuleConfig, type ModuleSecrets } from './config.js'
import {
	UpdateVariableDefinitions,
	applyMousePosition,
	applySysInfo,
	createEmptyState,
	diskSetKey,
	stateToVariableValues,
	type ListenerState,
} from './variables.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateActions } from './actions.js'
import { UpdateFeedbacks } from './feedbacks.js'
import { UpdatePresets } from './presets.js'
import { createHash } from 'node:crypto'

const SYS_INFO_FEEDBACKS = ['cpu_above', 'mem_percent_above', 'processes_above', 'disk_used_above']

export class ModuleInstance extends InstanceBase<ModuleConfig, ModuleSecrets> {
	socket: WebSocket | null = null
	config!: ModuleConfig
	secrets!: ModuleSecrets
	state: ListenerState = createEmptyState()
	/** When false, socket close should not trigger automatic reconnect (destroy / intentional reconnect). */
	shouldReconnect = true
	/** Avoid logging "Disconnected" on every failed reconnect attempt. */
	loggedDisconnect = false
	reconnectTimer: NodeJS.Timeout | null = null
	reconnectAttempts = 0
	reconnectDelay = 500 // Start with 500ms
	maxReconnectDelay = 10000 // Cap at 10 seconds
	reconnectIncrementMs = 500 // Increment by 500ms
	absoluteMaxReconnectDelay = 15000 // Absolute max of 15 seconds
	/** Pending relative mouse move, applied after the next mousePositionGetResponse. */
	pendingMouseAdjust: { dx: number; dy: number } | null = null
	/** Folder names from Listener's Allowed Write File Paths, for the Create / Write File dropdown. */
	fileWriteRoots: string[] = []
	/**
	 * Set while fileWriteRootsGet awaits its reply. Listener answers a client's commands in
	 * order, so the next error while this is set is the rejection of that request.
	 */
	fileWriteRootsPending = false
	/** Disk paths the variable, feedback and preset definitions were last built for. */
	definedDiskSet = diskSetKey([])

	async init(config: ModuleConfig, _isFirstInit: boolean, secrets: ModuleSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets

		this.updateActions()
		this.updateFeedbacks()
		this.updateVariableDefinitions()
		this.updatePresets()

		// Initially, set status to Warning until authenticated.
		this.updateStatus(InstanceStatus.UnknownWarning)
		this.connectSocket()
	}

	// Connect to the Bitfocus Listener WebSocket server.
	connectSocket(): void {
		this.clearReconnectTimer()

		const url = `ws://${this.config.host}:${this.config.port}/ws`
		this.log('debug', `Connecting to ${url}`)
		this.shouldReconnect = true
		this.socket = new WebSocket(url)
		const socket = this.socket

		socket.onopen = () => {
			if (this.socket !== socket) return
			this.log('debug', 'Socket connected')
			// Reset reconnection attempts on successful connection
			this.reconnectAttempts = 0
			this.reconnectDelay = 500
			this.loggedDisconnect = false
		}
		socket.onmessage = (event) => {
			if (this.socket !== socket) return
			let msg: Record<string, unknown>
			try {
				msg = JSON.parse(event.data as string) as Record<string, unknown>
			} catch (_e) {
				this.log('error', 'Invalid JSON received')
				return
			}
			this.handleMessage(msg)
		}
		// ws often fires onerror with an empty object before onclose; log disconnect there instead
		socket.onerror = () => undefined
		socket.onclose = () => {
			if (this.socket === socket) {
				this.socket = null
			}
			this.clearPendingMouseAdjust()
			this.clearTelemetryState({ mouse: true, sysInfo: true })

			if (!this.shouldReconnect) return

			if (!this.loggedDisconnect) {
				this.loggedDisconnect = true
				this.log('warn', 'Disconnected')
			}
			this.updateStatus(InstanceStatus.Disconnected, 'Disconnected')
			this.scheduleReconnect()
		}
	}

	handleMessage(msg: Record<string, unknown>): void {
		switch (msg.type) {
			case 'authChallenge': {
				const salt = typeof msg.salt === 'string' ? msg.salt : ''
				const hash = this.computeMD5(salt + (this.secrets.password ?? ''))
				this.sendCommand({ type: 'auth', password: hash })
				return
			}
			case 'authResponse': {
				if (msg.status === 'authenticated') {
					this.log('debug', 'Authentication successful')
					this.updateStatus(InstanceStatus.Ok)
					// Sent before the subscriptions so their errors can't be mistaken for its reply
					this.fileWriteRootsPending = true
					this.sendCommand({ type: 'fileWriteRootsGet' })
					this.applyConfiguredSubscriptions()
				} else {
					this.log('error', 'Authentication failed')
					this.updateStatus(InstanceStatus.AuthenticationFailure, 'Authentication failed')
					// Stop reconnecting until the user updates the password / config
					this.closeSocket(false)
				}
				return
			}
			case 'mousePositionUpdate': {
				// Continuous updates only while subscription is enabled
				if (this.config.subscribeMousePosition !== true) return
				if (applyMousePosition(this.state, msg.x, msg.y)) {
					this.publishMouseState()
				}
				return
			}
			case 'mousePositionGetResponse': {
				// One-shot Get Mouse Position always applies
				if (applyMousePosition(this.state, msg.x, msg.y)) {
					this.publishMouseState()
				}
				const pending = this.pendingMouseAdjust
				if (pending) {
					this.pendingMouseAdjust = null
					this.applyMouseAdjust(pending.dx, pending.dy)
				}
				return
			}
			case 'fileWriteRootsGetResponse':
			case 'fileWriteRootsChanged': {
				if (msg.type === 'fileWriteRootsGetResponse') this.fileWriteRootsPending = false
				this.setFileWriteRoots(
					Array.isArray(msg.roots) ? msg.roots.filter((r): r is string => typeof r === 'string') : [],
				)
				return
			}
			case 'error': {
				const message = typeof msg.message === 'string' ? msg.message : JSON.stringify(msg)
				if (this.fileWriteRootsPending) {
					// Expected when Create / Write File is off or Listener predates it
					this.fileWriteRootsPending = false
					this.setFileWriteRoots([])
					this.log('debug', `Folder list unavailable: ${message}`)
				} else {
					this.log('warn', `Listener: ${message}`)
				}
				return
			}
			case 'sysInfoUpdate': {
				if (this.config.subscribeSysInfo !== true) return
				if (applySysInfo(this.state, msg)) {
					this.publishSysInfoState()
				}
				return
			}
			default:
				this.log('debug', `Received message: ${JSON.stringify(msg)}`)
		}
	}

	/** Update the Create / Write File folder dropdown, rebuilding actions only when the list changed. */
	setFileWriteRoots(roots: string[]): void {
		const unchanged = roots.length === this.fileWriteRoots.length && roots.every((r, i) => r === this.fileWriteRoots[i])
		if (unchanged) return
		this.fileWriteRoots = roots
		this.updateActions()
	}

	// Compute MD5 hash using Node's crypto module.
	computeMD5(s: string): string {
		return createHash('md5').update(s).digest('hex')
	}

	// Send a command via the WebSocket connection.
	sendCommand(cmd: Record<string, unknown>): void {
		if (this.socket && this.socket.readyState === WebSocket.OPEN) {
			this.socket.send(JSON.stringify(cmd))
		} else {
			this.log('error', 'Socket not connected')
		}
	}

	/** Move the cursor by a relative offset. Uses known position, or fetches it first. */
	adjustMousePosition(dx: number, dy: number): void {
		if (this.state.mouseX !== null && this.state.mouseY !== null) {
			this.applyMouseAdjust(dx, dy)
			return
		}

		if (this.pendingMouseAdjust) {
			this.pendingMouseAdjust.dx += dx
			this.pendingMouseAdjust.dy += dy
			// Re-request in case the previous get was lost (disconnect / failed send)
			this.sendCommand({ type: 'mousePositionGet' })
			return
		}

		this.pendingMouseAdjust = { dx, dy }
		this.sendCommand({ type: 'mousePositionGet' })
	}

	applyMouseAdjust(dx: number, dy: number): void {
		if (this.state.mouseX === null || this.state.mouseY === null) {
			this.log('warn', 'Cannot adjust mouse position: current position unknown')
			return
		}

		const x = Math.round(this.state.mouseX + dx)
		const y = Math.round(this.state.mouseY + dy)
		this.setMousePosition(x, y)
	}

	/** Absolute mouse move; also updates local state so subsequent adjusts stay in sync. */
	setMousePosition(x: number, y: number): void {
		this.sendCommand({
			type: 'mousePositionSet',
			x: String(x),
			y: String(y),
		})
		if (applyMousePosition(this.state, x, y)) {
			this.publishMouseState()
		}
	}

	applyConfiguredSubscriptions(): void {
		const sysInfo = this.config.subscribeSysInfo === true
		const mouse = this.config.subscribeMousePosition === true

		this.log('debug', `Applying subscriptions: sysInfo=${sysInfo}, mousePosition=${mouse}`)

		this.sendCommand({ type: sysInfo ? 'subscribeSysInfo' : 'unsubscribeSysInfo' })
		this.sendCommand({ type: mouse ? 'subscribeMousePosition' : 'unsubscribeMousePosition' })

		// Drop stale values for anything we are not subscribed to
		this.clearTelemetryState({ mouse: !mouse, sysInfo: !sysInfo })
	}

	clearPendingMouseAdjust(): void {
		this.pendingMouseAdjust = null
	}

	clearTelemetryState(parts: { mouse: boolean; sysInfo: boolean }): void {
		let changed = false

		if (parts.mouse) {
			if (this.state.mouseX !== null || this.state.mouseY !== null) {
				this.state.mouseX = null
				this.state.mouseY = null
				changed = true
			}
		}

		if (parts.sysInfo) {
			if (
				this.state.cpu !== null ||
				this.state.maxCpu !== null ||
				this.state.mem !== null ||
				this.state.maxMem !== null ||
				this.state.memPercent !== null ||
				this.state.processes !== null ||
				this.state.disks.length > 0
			) {
				this.state.cpu = null
				this.state.maxCpu = null
				this.state.mem = null
				this.state.maxMem = null
				this.state.memPercent = null
				this.state.processes = null
				this.state.disks = []
				changed = true
			}
		}

		if (!changed) return

		this.syncDiskDefinitions()
		this.setVariableValues(stateToVariableValues(this.state))
		if (parts.mouse) this.checkFeedbacks('mouse_x_above', 'mouse_y_above')
		if (parts.sysInfo) this.checkFeedbacks(...SYS_INFO_FEEDBACKS)
	}

	publishMouseState(): void {
		this.setVariableValues(stateToVariableValues(this.state))
		this.checkFeedbacks('mouse_x_above', 'mouse_y_above')
	}

	publishSysInfoState(): void {
		this.syncDiskDefinitions()
		this.setVariableValues(stateToVariableValues(this.state))
		this.checkFeedbacks(...SYS_INFO_FEEDBACKS)
	}

	/** Rebuild the per-disk definitions when a disk appears or goes away (e.g. a USB drive). */
	syncDiskDefinitions(): void {
		const key = diskSetKey(this.state.disks)
		if (key === this.definedDiskSet) return
		this.definedDiskSet = key
		this.updateVariableDefinitions()
		this.updateFeedbacks()
		this.updatePresets()
	}

	clearReconnectTimer(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}
	}

	closeSocket(allowReconnect: boolean): void {
		this.shouldReconnect = allowReconnect
		this.clearReconnectTimer()
		this.clearPendingMouseAdjust()
		this.clearTelemetryState({ mouse: true, sysInfo: true })

		if (!this.socket) return

		const socket = this.socket
		this.socket = null

		// Closing while CONNECTING emits "WebSocket was closed before the connection was
		// established" — keep a no-op handler so that does not crash the process.
		socket.onopen = null
		socket.onmessage = null
		socket.onclose = null
		socket.onerror = () => undefined

		if (socket.readyState === WebSocket.CONNECTING) {
			socket.terminate()
		} else if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CLOSING) {
			socket.close()
		}
	}

	// Schedule a reconnection attempt with backoff
	scheduleReconnect(): void {
		if (!this.shouldReconnect) return

		this.clearReconnectTimer()

		// Calculate the next reconnect delay with backoff
		this.reconnectAttempts++

		// Calculate delay: 500ms, 1000ms, 1500ms, etc. up to maxReconnectDelay
		this.reconnectDelay = Math.min(this.reconnectIncrementMs * this.reconnectAttempts, this.maxReconnectDelay)

		// Ensure we never exceed the absolute maximum delay
		const actualDelay = Math.min(this.reconnectDelay, this.absoluteMaxReconnectDelay)

		this.log('debug', `Scheduling reconnect attempt ${this.reconnectAttempts} in ${actualDelay}ms`)

		// Schedule the reconnection
		this.reconnectTimer = setTimeout(() => {
			if (!this.shouldReconnect) return
			this.log('debug', `Attempting to reconnect (attempt ${this.reconnectAttempts})`)
			this.connectSocket()
		}, actualDelay)
	}

	async destroy(): Promise<void> {
		this.log('debug', 'destroy')
		this.closeSocket(false)
	}

	async configUpdated(config: ModuleConfig, secrets: ModuleSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets

		// Reset reconnection state
		this.reconnectAttempts = 0
		this.reconnectDelay = 500

		// The host may have changed; don't offer the previous Listener's folders
		this.fileWriteRootsPending = false
		this.setFileWriteRoots([])

		// Reconnect so Listener drops any previous subscriptions and we re-apply from config
		this.closeSocket(false)
		this.connectSocket()
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}

	updateActions(): void {
		UpdateActions(this)
	}

	updateFeedbacks(): void {
		UpdateFeedbacks(this)
	}

	updateVariableDefinitions(): void {
		UpdateVariableDefinitions(this)
	}

	updatePresets(): void {
		UpdatePresets(this)
	}
}

runEntrypoint(ModuleInstance, UpgradeScripts)
