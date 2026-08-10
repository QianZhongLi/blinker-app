import CryptoJS from 'crypto-js';

export interface AltchaChallenge {
    algorithm: string;
    challenge: string;
    maxnumber: number;
    salt: string;
    signature: string;
}

function isNonEmptyString(value: any): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

export async function solveAltchaChallenge(challenge: AltchaChallenge): Promise<string> {
    if (
        !challenge
        || !isNonEmptyString(challenge.algorithm)
        || challenge.algorithm.toUpperCase() !== 'SHA-256'
        || !isNonEmptyString(challenge.challenge)
        || !Number.isInteger(challenge.maxnumber)
        || challenge.maxnumber < 0
        || !isNonEmptyString(challenge.salt)
        || !isNonEmptyString(challenge.signature)
    ) {
        throw new Error('Invalid ALTCHA challenge');
    }

    const expectedHash = challenge.challenge.toLowerCase();
    for (let number = 0; number <= challenge.maxnumber; number++) {
        const candidateHash = CryptoJS.SHA256(`${challenge.salt}${number}`)
            .toString(CryptoJS.enc.Hex)
            .toLowerCase();
        if (candidateHash === expectedHash) {
            const payload = {
                algorithm: challenge.algorithm,
                challenge: challenge.challenge,
                number,
                salt: challenge.salt,
                signature: challenge.signature
            };
            return CryptoJS.enc.Base64.stringify(
                CryptoJS.enc.Utf8.parse(JSON.stringify(payload))
            );
        }
        if (number > 0 && number % 1000 === 0) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    throw new Error('Unable to solve ALTCHA challenge');
}
