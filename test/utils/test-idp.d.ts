export interface IdpUser {
    sub: string;
    email: string;
    given_name?: string;
    family_name?: string;
    groups?: string[];
}
export interface TestIdp {
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret: string;
    login(user: IdpUser | null): void;
    forgeSignature(on: boolean): void;
    close(): Promise<void>;
}
export declare function startTestIdp(opts?: {
    port?: number;
    clientId?: string;
    clientSecret?: string;
    user?: IdpUser | null;
}): Promise<TestIdp>;
