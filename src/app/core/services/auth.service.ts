import { Injectable } from '@angular/core';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { API } from 'src/app/configs/api.config';
import { sha256 } from '../functions/func';
import { NavController } from '@ionic/angular';
import { environment } from 'src/environments/environment';


@Injectable({
    providedIn: 'root'
})
export class AuthService {
    private altchaPayload: any = null;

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
        console.log('check auth expires');
        if (environment.devAuthBypass) {
            console.log('dev auth bypass');
            return true;
        }
        if (!this.isLogin()) return false;
        return this.http.get(API.AUTH.CHECK)
            .toPromise()
            .then(resp => {
                console.log(resp);
                return true;
            })
            .catch(this.handleError);
    }

    async sendEmailCode(email: string): Promise<boolean> {
        if (environment.devAuthBypass) return true;
        try {
            const challenge: any = await this.http.get(API.AUTH.CHALLENGE).toPromise();
            this.altchaPayload = challenge && challenge.data ? challenge.data : challenge;
            await this.http.post(API.AUTH.EMAIL_CODE, {
                email,
                altcha: this.altchaPayload
            }).toPromise();
            return true;
        } catch (error) {
            this.altchaPayload = null;
            return this.handleError(error);
        }
    }

    async login(email: string, code: string): Promise<boolean> {
        if (environment.devAuthBypass) {
            this.dataService.auth = {
                uuid: email || 'localuser',
                token: environment.userToken
            };
            return true;
        }

        try {
            if (!this.altchaPayload) {
                const challenge: any = await this.http.get(API.AUTH.CHALLENGE).toPromise();
                this.altchaPayload = challenge && challenge.data ? challenge.data : challenge;
            }
            const response: any = await this.http.post(API.AUTH.LOGIN, {
                email,
                code,
                altcha: this.altchaPayload
            }).toPromise();
            const accessToken = response && (
                response.access_token
                || (response.data && response.data.access_token)
            );
            if (!accessToken) return false;
            this.dataService.auth = {
                uuid: email,
                token: accessToken
            };
            this.altchaPayload = null;
            return true;
        } catch (error) {
            return this.handleError(error);
        }
    }

    logout() {
        if (this.token && !environment.devAuthBypass) {
            this.http.post(API.AUTH.LOGOUT, {})
                .subscribe(() => undefined, () => undefined);
        }
        this.altchaPayload = null;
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
                console.log(response);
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
                console.log(response);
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
                console.log(response);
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
