export function latch(label: string) {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
        release = resolve;
    });
    async function wait(...participants: Promise<unknown>[]) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                ready,
                ...participants.map((participant) =>
                    participant.then(() => {
                        throw new Error(`Participant finished before ${label}`);
                    }),
                ),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () =>
                            reject(new Error(`Timed out waiting for ${label}`)),
                        4_000,
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    return { wait, release };
}
