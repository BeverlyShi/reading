import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSelectionArbiter } from './selectionArbiter';

describe('selectionArbiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  // Test 1: mouseup alone (Chrome path) → fire after 150ms
  it('should fire once after 150ms when only mouseup signal received', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    arbiter.onSignal('mouseup', { text: 'hello' });
    expect(fire).not.toHaveBeenCalled();
    expect(arbiter.isPending()).toBe(true);

    vi.advanceTimersByTime(150);
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'hello' });
    expect(arbiter.isPending()).toBe(false);
  });

  // Test 2: WKWebView path — selectionchange with debounce + lazy snap evaluation
  it('should debounce selectionchange 200ms, then fire 150ms later with lazy snap evaluation', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    const snapProducer = vi.fn(() => ({ text: 'world' }));

    // Signal selectionchange with lazy producer
    arbiter.onSignal('selectionchange', snapProducer);
    expect(snapProducer).not.toHaveBeenCalled();
    expect(fire).not.toHaveBeenCalled();

    // Advance 200ms: debounce expires, snap producer is called
    vi.advanceTimersByTime(200);
    expect(snapProducer).toHaveBeenCalledOnce();
    expect(fire).not.toHaveBeenCalled();

    // Advance 150ms more: fire callback fires
    vi.advanceTimersByTime(150);
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'world' });
  });

  // Test 3: polling alone (no mouseup/selectionchange) → fire once
  it('should fire once when only poll signal received', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    arbiter.onSignal('poll', { text: 'polled' });
    expect(fire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'polled' });
  });

  // Test 4: race condition — mouseup schedules, then selectionchange/poll ignored
  it('should ignore selectionchange and poll signals when mouseup already scheduled', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    // mouseup fires first, schedules
    arbiter.onSignal('mouseup', { text: 'mouseup_snap' });
    expect(arbiter.isPending()).toBe(true);

    // selectionchange arrives but is ignored (fireTimer exists)
    arbiter.onSignal('selectionchange', { text: 'selectionchange_snap' });

    // poll arrives but is ignored (fireTimer exists)
    arbiter.onSignal('poll', { text: 'poll_snap' });

    // Only mouseup snap fires
    vi.advanceTimersByTime(150);
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'mouseup_snap' });
  });

  // Test 5: onCleared does not fire, only calls callback
  it('onCleared should call deps.onCleared and cancel debounce, but not fire', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    // Start a selectionchange debounce
    const snapProducer = vi.fn(() => ({ text: 'snap' }));
    arbiter.onSignal('selectionchange', snapProducer);

    // Call onCleared before debounce expires
    arbiter.onCleared('selectionchange');

    expect(onCleared).toHaveBeenCalledOnce();
    expect(fire).not.toHaveBeenCalled();

    // Advance all timers: debounce was cancelled, fire never scheduled
    vi.advanceTimersByTime(500);
    expect(snapProducer).not.toHaveBeenCalled();
    expect(fire).not.toHaveBeenCalled();
  });

  // Test 6: null snap (or null producer result) → no schedule, isPending false
  it('should not schedule when snap is null or producer returns null', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    // mouseup with null snap
    arbiter.onSignal('mouseup', null);
    expect(fire).not.toHaveBeenCalled();
    expect(arbiter.isPending()).toBe(false);

    // selectionchange with null-returning producer
    arbiter.onSignal('selectionchange', () => null);
    vi.advanceTimersByTime(200);
    expect(fire).not.toHaveBeenCalled();

    // poll with null snap
    arbiter.onSignal('poll', null);
    expect(fire).not.toHaveBeenCalled();
    expect(arbiter.isPending()).toBe(false);
  });

  // Test 7: isPending true during 150ms window, false after fire
  it('isPending should be true during 150ms window, false after fire', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    arbiter.onSignal('mouseup', { text: 'snap' });
    expect(arbiter.isPending()).toBe(true);

    vi.advanceTimersByTime(75); // halfway
    expect(arbiter.isPending()).toBe(true);

    vi.advanceTimersByTime(75); // complete 150ms
    expect(arbiter.isPending()).toBe(false);
    expect(fire).toHaveBeenCalledOnce();
  });

  // Test 8: debounce reset when new selectionchange arrives during debounce window
  it('should reset debounce timer when new selectionchange arrives', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    const snapProducer1 = vi.fn(() => ({ text: 'snap1' }));
    const snapProducer2 = vi.fn(() => ({ text: 'snap2' }));

    // First selectionchange
    arbiter.onSignal('selectionchange', snapProducer1);
    vi.advanceTimersByTime(100); // halfway through 200ms debounce

    // Second selectionchange resets debounce
    arbiter.onSignal('selectionchange', snapProducer2);
    vi.advanceTimersByTime(100); // only 100ms elapsed since second signal

    // First producer should NOT have been called yet
    expect(snapProducer1).not.toHaveBeenCalled();
    expect(snapProducer2).not.toHaveBeenCalled();

    // Advance another 100ms to complete the second debounce
    vi.advanceTimersByTime(100);
    expect(snapProducer2).toHaveBeenCalledOnce();
    expect(snapProducer1).not.toHaveBeenCalled(); // reset cancelled it

    // Advance 150ms for the fire
    vi.advanceTimersByTime(150);
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'snap2' });
  });

  // Test 9: dispose cleans up all timers
  it('should clean up all timers on dispose', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    arbiter.onSignal('mouseup', { text: 'snap' });
    expect(arbiter.isPending()).toBe(true);

    arbiter.dispose();
    expect(arbiter.isPending()).toBe(false);

    // Advance all remaining timers: fire should not be called
    vi.advanceTimersByTime(500);
    expect(fire).not.toHaveBeenCalled();
  });

  // Test 10: mouseup always wins — reschedules even when a fire is pending
  it('mouseup during pending fire window should reschedule with the fresh snap', () => {
    const fire = vi.fn();
    const onCleared = vi.fn();
    const arbiter = createSelectionArbiter({ fire, onCleared });

    // poll schedules first
    arbiter.onSignal('poll', { text: 'stale' });
    vi.advanceTimersByTime(100); // 50ms left on the pending fire

    // mouseup arrives with a fresh snap: must replace, not be ignored
    arbiter.onSignal('mouseup', { text: 'fresh' });
    vi.advanceTimersByTime(100); // old timer would have fired by now
    expect(fire).not.toHaveBeenCalled(); // timer was reset

    vi.advanceTimersByTime(50); // complete the rescheduled 150ms
    expect(fire).toHaveBeenCalledOnce();
    expect(fire).toHaveBeenCalledWith({ text: 'fresh' });
  });
});
