export type SandboxView = 'feed' | 'drafts' | 'confirm' | 'positions' | 'voice' | 'receipt' | 'exit';
export type Gesture = 'up' | 'down' | 'click' | 'double_click' | 'long_press' | 'long_press_release';

export function hasNativeBridge(host: object) {
  if (!('flutter_inappwebview' in host)) return false;
  const transport = host.flutter_inappwebview;
  return transport !== null && typeof transport === 'object' && 'callHandler' in transport && typeof transport.callHandler === 'function';
}

export function previewGesture(view: SandboxView, gesture: Gesture): SandboxView {
  if (view === 'exit') return gesture === 'click' ? 'feed' : view;
  if (gesture === 'double_click') return 'exit';
  if (gesture === 'long_press') return view === 'feed' || view === 'voice' ? 'voice' : view;
  if (gesture === 'long_press_release') return view === 'voice' ? 'confirm' : view;
  if (gesture === 'click') {
    if (view === 'feed') return 'voice';
    if (view === 'voice' || view === 'drafts') return 'confirm';
    if (view === 'positions') return 'drafts';
    if (view === 'confirm') return 'receipt';
    return 'feed';
  }
  if (gesture === 'up') {
    if (view === 'feed') return 'positions';
    if (view === 'drafts' || view === 'positions') return 'feed';
  }
  if (gesture === 'down') {
    if (view === 'feed') return 'drafts';
    if (view === 'confirm' || view === 'drafts' || view === 'voice' || view === 'receipt') return 'positions';
    if (view === 'positions') return 'feed';
  }
  return view;
}
