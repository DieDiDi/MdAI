// Minimal transport types used by the vendored ACP client.
export interface Proc {
  write(data: string): void;
  onStdoutLine(listener: (line: string) => void): void;
  onStderr(listener: (chunk: string) => void): void;
  exited: Promise<number | null>;
  kill(): Promise<void>;
}

export interface Spawner {
  spawn(command: string, args: string[], options: {
    cwd: string;
    env: Record<string, string>;
  }): Promise<Proc>;
}
