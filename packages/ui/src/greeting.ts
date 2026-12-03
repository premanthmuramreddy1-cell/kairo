// Home screen greeting by local hour (0-23).
export function greetingFor(hour: number) {
  return hour < 5 ? 'Up late?' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}
