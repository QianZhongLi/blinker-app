import { Injectable } from '@angular/core';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { BlinkerResponse } from '../model/response.model';
import { API } from 'src/app/configs/api.config';
import { sha256 } from '../functions/func';
import { NavController } from '@ionic/angular';
import { environment } from 'src/environments/environment';
import { solveAltchaChallenge } from '../functions/altcha';


@Injectable({
    providedIn: 'root'
})
export class AuthService {

    get uuid() {
        return this.dataService.auth && this.dataService.auth.uuid
    }

    get token() {
        return this.dataService.auth && this.dataService.auth.token
    }

    constructor(
        private http: HttpClient,
        private dataService: DataService,
        private navCtrl: NavController
    ) { }

    init() {
        this.dataService.authCheck.subscribe(state => {
            if (state)
                this.checkAuthState()
        });
    }

    isLogin() {
        return !!(this.dataService.auth && this.dataService.auth.token)
    }

    // 检查是否有其他设备登录
    async checkAuthState(): Promise<boolean> {
        if (environment.devAuthBypass) {
            return true;
        }
        if (!this.isLogin()) return false;
        const request = environment.authMode === 'aily'
            ? this.http.get(API.AUTH.ME)
            : this.http.get(API.AUTH.CHECK, {
                params: { uuid: this.uuid, token: this.token }
            });
        return request.toPromise()
            .then(() => true)
            .catch(this.handleError);
    }

    async sendEmailCode(email: string): Promise<boolean> {
        if (environment.authMode !== 'aily') return false;
        if (environment.devAuthBypass) return true;
        try {
            const challenge: any = await this.http.get(API.AUTH.CHALLENGE).toPromise();
            const rawChallenge = challenge && challenge.data ? challenge.data : challenge;
            const altcha = await solveAltchaChallenge(rawChallenge);
            const response: any = await this.http.post(API.AUTH.EMAIL_CODE, {
                email,
                altcha
            }).toPromise();
            return response && response.status === 200;
        } catch (error) {
            return this.handleError(error);
        }
    }

    async login(identifier: string, credential: string): Promise<boolean> {
        if (environment.devAuthBypass) {
            this.dataService.auth = {
                uuid: identifier || 'localuser',
                token: environment.userToken
            };
            return true;
        }

        if (environment.authMode === 'aily') {
            return this.loginWithEmail(identifier, credential);
        }

        return this.http.get<BlinkerResponse>(API.AUTH.LOGIN, {
            params: {
                username: identifier,
                password: sha256(credential)
            }
        })
            .toPromise()
            .then(resp => {
                if (resp.message == 1000) {
                    this.dataService.auth = resp.detail
                    return true
                } else {
                    return false
                }
            })
            .catch(this.handleError);
    }

    private async loginWithEmail(email: string, code: string): Promise<boolean> {
        try {
            const response: any = await this.http.post(API.AUTH.EMAIL_LOGIN, {
                email,
                code
            }).toPromise();
            const data = response && response.status === 200 ? response.data : null;
            const accessToken = data && data.access_token;
            const refreshToken = data && data.refresh_token;
            if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
                return false;
            }
            this.dataService.auth = {
                uuid: data.user && typeof data.user.id === 'string' ? data.user.id : email,
                token: accessToken,
                refreshToken: typeof refreshToken === 'string' ? refreshToken : undefined
            };
            return true;
        } catch (error) {
            return this.handleError(error);
        }
    }

    logout() {
        if (environment.authMode === 'aily' && this.token && !environment.devAuthBypass) {
            this.http.post(API.AUTH.LOGOUT, {})
                .subscribe(() => undefined, () => undefined);
        }
        this.dataService.removeAuthData();
        this.dataService.authDataExpire.next(true);
        this.dataService.authDataLoader.next(false);
        this.dataService.userDataLoader.next(false);
        this.navCtrl.navigateRoot('/login');
    }

    register(phone, smscode, password): Promise<boolean> {
        if (environment.devAuthBypass) {
            this.dataService.auth = {
                uuid: phone || 'localuser',
                token: environment.userToken
            };
            return Promise.resolve(true);
        }

        return this.http.get(API.AUTH.REGISTER, {
            params: {
                phone: phone,
                smsCode: smscode,
                password: sha256(password)
            }
        })
            .toPromise()
            .then(response => {
                let data = JSON.parse(JSON.stringify(response));
                if (data.message == 1000) {
                    this.dataService.auth = data.detail
                    return true;
                } else
                    return false;
            })
            .catch(this.handleError);
    }

    retrieve(phone, smscode, password): Promise<boolean> {
        if (environment.devAuthBypass) {
            return Promise.resolve(true);
        }
        return this.http.get(API.AUTH.RETRIEVE, {
            params: {
                phone: phone,
                smsCode: smscode,
                password: sha256(password)
            }
        })
            .toPromise()
            .then(response => {
                let data = JSON.parse(JSON.stringify(response));
                if (data.message == 1000) {
                    return true;
                } else
                    return false;
            })
            .catch(this.handleError);
    }

    getSmscode(phone, action): Promise<boolean> {
        if (environment.devAuthBypass) {
            return Promise.resolve(true);
        }
        return this.http
            .get(API.AUTH.SMSCODE, {
                params: {
                    phone: phone,
                    sendType: action
                }
            })
            .toPromise()
            .then(response => {
                let data = JSON.parse(JSON.stringify(response));
                if (data.message == 1000) {
                    return true;
                } else
                    return false;
            })
            .catch(this.handleError);
    }

    handleError(error: any): boolean {
        console.error('An error occurred', error);
        return false;
    }

}
