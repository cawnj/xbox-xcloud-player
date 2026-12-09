import GamepadDriver from '../src/Driver/Gamepad'
import xCloudPlayer from '../src/Library'
import { mockRTCPeerConnection } from './TestHelper';

mockRTCPeerConnection();

describe('GamepadDriver', () => {
    it('should load without errors', () => {
        const player = new xCloudPlayer('MockId', {})
        player.bind()
        const driver = new GamepadDriver()

        driver.setApplication(player)
        expect(driver).toBeInstanceOf(GamepadDriver)
        expect(driver._application).toBeInstanceOf(xCloudPlayer)
    })

    it('should queue gamepad states when pressing a button', (done) => {
        const player = new xCloudPlayer('MockId', {})
        player.bind()
        const driver = new GamepadDriver()

        driver.setApplication(player)
        driver.pressButton(0, 'Nexus')

        expect(player.getChannelProcessor('input')._gamepadFrames).toHaveLength(1)
        expect(player.getChannelProcessor('input')._gamepadFrames[0].Nexus).toBe(1)

        setTimeout(() => {
            // console.info(player.getChannelProcessor('input')._gamepadFrames)
            expect(player.getChannelProcessor('input')._gamepadFrames).toHaveLength(2)
            expect(player.getChannelProcessor('input')._gamepadFrames[1].Nexus).toBe(0)

            done()
        }, 100)
    })
})

describe('Gamepad player slots', () => {
    let gamepads: Array<Gamepad | null>
    let player: xCloudPlayer
    let driver: GamepadDriver
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(global, 'navigator')
    const windowDescriptor = Object.getOwnPropertyDescriptor(global, 'window')

    function gamepad(index: number, pressed = false): Gamepad {
        return {
            id: `controller-${index}`,
            index,
            connected: true,
            buttons: Array.from({ length: 17 }, (_, button) => ({ value: button === 0 && pressed ? 1 : 0 })),
            axes: [0, 0, 0, 0],
            vibrationActuator: { type: 'dual-rumble', playEffect: jest.fn() },
        } as unknown as Gamepad
    }

    beforeEach(() => {
        jest.useFakeTimers()
        gamepads = [null, null, null, null]
        Object.defineProperty(global, 'navigator', { configurable: true, value: { getGamepads: () => gamepads } })
        Object.defineProperty(global, 'window', {
            configurable: true,
            value: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
        })
        player = new xCloudPlayer('MockId', {})
        player.bind()
        driver = player._inputDriver
        jest.spyOn(player.getChannelProcessor('input'), 'send').mockImplementation(() => {})
        jest.spyOn(player.getChannelProcessor('control'), 'sendGamepadAdded').mockImplementation(() => {})
        jest.spyOn(player.getChannelProcessor('control'), 'sendGamepadRemoved').mockImplementation(() => {})
    })

    afterEach(() => {
        jest.clearAllTimers()
        jest.useRealTimers()
        for (const [name, descriptor] of [['navigator', navigatorDescriptor], ['window', windowDescriptor]] as const) {
            if (descriptor) Object.defineProperty(global, name, descriptor)
            else delete (global as any)[name]
        }
    })

    it.each([0, 1, 2, 5])('maps a controller in browser slot %i to Xbox player 0', (index) => {
        gamepads = Array(index + 1).fill(null)
        gamepads[index] = gamepad(index, true)
        expect(driver.requestStates()).toEqual([expect.objectContaining({ GamepadIndex: 0, A: 1 })])
    })

    it('preserves ordinary contiguous controller numbers', () => {
        gamepads = [gamepad(0), gamepad(1), null, null]
        expect(driver.requestStates().map(state => state.GamepadIndex)).toEqual([0, 1])
    })

    it('assigns the first connected browser device to player 1', () => {
        const first = gamepad(2)
        gamepads[2] = first
        driver.requestStates()
        gamepads[0] = gamepad(0)
        driver.requestStates()
        expect(driver.getGamepad(0)).toBe(gamepads[0])
        expect(driver.getGamepad(1)).toBe(first)
    })

    it('promotes an available controller when the primary disconnects', () => {
        const second = gamepad(1)
        gamepads = [gamepad(0), second, null, null]
        driver.requestStates()
        gamepads[0] = null
        expect(driver.requestStates().map(state => state.GamepadIndex)).toEqual([0])
        gamepads[3] = gamepad(3)
        driver.requestStates()
        expect(driver.getGamepad(0)).toBe(second)
        expect(driver.getGamepad(1)).toBe(gamepads[3])
    })

    it('keeps player 1 available after the Deck device disappears during Xbox hotplug', () => {
        gamepads = [gamepad(0), gamepad(1, true), gamepad(2, true), null]
        driver.requestStates()
        gamepads[0] = null
        expect(driver.requestStates()).toEqual([
            expect.objectContaining({ GamepadIndex: 0, A: 1 }),
            expect.objectContaining({ GamepadIndex: 1, A: 1 }),
        ])
    })

    it('does not activate a duplicate player for Steam virtual and physical devices', () => {
        gamepads = [null, gamepad(1, true), gamepad(2, true), null]
        const control = player.getChannelProcessor('control')
        jest.spyOn(control, 'send').mockImplementation(() => {})
        control.start()
        jest.advanceTimersByTime(500)
        expect(driver.requestStates()).toEqual([
            expect.objectContaining({ GamepadIndex: 0, A: 1 }),
            expect.objectContaining({ GamepadIndex: 1, A: 1 }),
        ])
        expect(control.sendGamepadAdded.mock.calls).toEqual([[0]])
    })

    it('limits console slots to four controllers', () => {
        gamepads = Array.from({ length: 5 }, (_, index) => gamepad(index))
        expect(driver.requestStates().map(state => state.GamepadIndex)).toEqual([0, 1, 2, 3])
    })

    function vibrate(index: number) {
        const data = new Uint8Array(13)
        data[0] = 128
        data[3] = index
        data[4] = 100
        player.getChannelProcessor('input').onMessage({ data: data.buffer })
    }

    it('routes rumble through the same mapping as button input', () => {
        gamepads[2] = gamepad(2)
        gamepads[3] = gamepad(3)
        driver.requestStates()
        vibrate(0)
        expect(gamepads[2]!.vibrationActuator!.playEffect).toHaveBeenCalled()
        expect(gamepads[3]!.vibrationActuator!.playEffect).not.toHaveBeenCalled()
    })

    it('ignores rumble for a disconnected controller', () => {
        gamepads[2] = gamepad(2)
        driver.requestStates()
        gamepads[2] = null
        expect(() => vibrate(0)).not.toThrow()
    })

    it('preserves vibration support for existing custom drivers', () => {
        gamepads[0] = gamepad(0)
        player._inputDriver = { requestStates: () => [] }
        vibrate(0)
        expect(gamepads[0]!.vibrationActuator!.playEffect).toHaveBeenCalled()
    })

    it('keeps legacy input on player 1 after its controller disconnects', () => {
        gamepads = [gamepad(0), gamepad(1, true), null, null]
        driver.requestStates()
        gamepads[0] = null
        const input = player.getChannelProcessor('input')
        const queue = jest.spyOn(input, 'queueGamepadState')
        input.start()
        jest.advanceTimersByTime(16)
        expect(queue).toHaveBeenCalledWith(expect.objectContaining({ GamepadIndex: 0, A: 1 }))
    })

    it('routes the keyboard Home button to the current primary controller', () => {
        gamepads = [gamepad(0), gamepad(1), null, null]
        driver.requestStates()
        gamepads[0] = null
        driver._nexusOverrideN = true
        const input = player.getChannelProcessor('input')
        const queue = jest.spyOn(input, 'queueGamepadStates')
        driver.run()
        expect(queue).toHaveBeenCalledWith([expect.objectContaining({ GamepadIndex: 0, Nexus: 1 })])
    })
})
