import {Ionicons} from '@expo/vector-icons';
import {ImageManipulator,SaveFormat} from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import {router} from 'expo-router';
import React,{useEffect,useState} from 'react';
import {Pressable,Text,TextInput,View} from 'react-native';
import type {AccountProfile} from '@relight/cloud';
import {AvatarImage} from '@/studio/AvatarImage';
import {useStudio} from '@/studio/store';
import {colors} from '@/studio/theme';
import {EmptyState,Page,PageTitle,PrimaryButton} from '@/studio/ui';

type EditableProfile=Omit<AccountProfile,'email'>;
const empty:EditableProfile={displayName:'',region:'',age:null,school:'',bio:'',avatarDataUri:null};
const editable=(profile:AccountProfile):EditableProfile=>({displayName:profile.displayName,region:profile.region,age:profile.age,school:profile.school,bio:profile.bio,avatarDataUri:profile.avatarDataUri});
const LOCATION_UNAVAILABLE='暂时无法获取当前位置。你可以手动填写地区；在模拟器中测试时，请先设置一个模拟位置。';

function Field({label,value,onChangeText,placeholder,maxLength,keyboardType,multiline}:{label:string;value:string;onChangeText:(value:string)=>void;placeholder:string;maxLength:number;keyboardType?:'number-pad';multiline?:boolean}){
  return <View style={{gap:9,marginBottom:19}}>
    <Text style={{fontSize:13,fontWeight:'700',color:colors.ink}}>{label}</Text>
    <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} maxLength={maxLength} keyboardType={keyboardType} multiline={multiline} textAlignVertical={multiline?'top':'center'} style={{backgroundColor:colors.white,borderColor:colors.line,borderWidth:1,borderRadius:15,minHeight:54,paddingHorizontal:17,paddingVertical:multiline?16:10,fontSize:15,color:colors.ink,...(multiline?{height:105}:{})}} />
  </View>;
}

export default function ProfileEditScreen(){
  const store=useStudio();
  const [form,setForm]=useState<EditableProfile>(()=>store.accountProfile?editable(store.accountProfile):empty),[loaded,setLoaded]=useState(!!store.accountProfile),[busy,setBusy]=useState(false),[locating,setLocating]=useState(false),[error,setError]=useState('');
  const change=<K extends keyof EditableProfile>(key:K,value:EditableProfile[K])=>setForm(current=>({...current,[key]:value}));
  useEffect(()=>{
    if(loaded||!store.cloudAuth||!store.isOnline)return;
    let active=true;
    void store.cloudAuth.profile().then(profile=>{if(active){setForm(editable(profile));setLoaded(true);}}).catch(e=>{if(active)setError(e instanceof Error?e.message:'资料读取失败，请稍后重试。');});
    return()=>{active=false;};
  },[store.cloudAuth,store.isOnline,loaded]);

  if(!store.isOnline)return <Page><EmptyState icon="cloud-offline-outline" title="目前为本地状态" description="个人资料保存在云端，请恢复联网后再修改。"/></Page>;

  async function chooseAvatar(){
    if(busy||!store.cloudAuth)return;
    try{
      // Use the modern library picker. The iOS editing sheet can stay blank on Simulator.
      const result=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],allowsEditing:false,quality:1});
      if(result.canceled)return;
      setBusy(true);setError('');
      const context=ImageManipulator.manipulate(result.assets[0].uri,{maxWidth:640,maxHeight:640});
      const source=await context.renderAsync();
      const side=Math.min(source.width,source.height);
      const square=ImageManipulator.manipulate(source);
      square.crop({originX:Math.floor((source.width-side)/2),originY:Math.floor((source.height-side)/2),width:side,height:side});
      square.resize({width:320,height:320});
      const rendered=await square.renderAsync();
      const saved=await rendered.saveAsync({format:SaveFormat.JPEG,compress:0.72,base64:true});
      if(!saved.base64||saved.base64.length>430000)throw new Error('头像过大，请选择另一张照片。');
      const avatarDataUri='data:image/jpeg;base64,'+saved.base64;
      change('avatarDataUri',avatarDataUri);
      const remote=store.accountProfile??await store.cloudAuth.profile();
      await store.cloudAuth.updateProfile({...editable(remote),avatarDataUri});
      await store.refreshAccountProfile();
      setError('');
    }catch(e){setError(e instanceof Error?e.message:'无法保存头像，请重试。');}
    finally{setBusy(false);}
  }

  async function fillCurrentRegion(){
    setLocating(true);setError('');
    try{
      const permission=await Location.requestForegroundPermissionsAsync();
      if(!permission.granted)throw new Error('未获得定位权限，你仍可手动填写地区。');
      if(!await Location.hasServicesEnabledAsync())throw new Error('设备定位服务未开启，你仍可手动填写地区。');
      let position=await Location.getLastKnownPositionAsync({maxAge:5*60*1000,requiredAccuracy:20000});
      if(!position){
        try{position=await Location.getCurrentPositionAsync({accuracy:Location.Accuracy.Low});}
        catch{throw new Error(LOCATION_UNAVAILABLE);}
      }
      const addresses=await Location.reverseGeocodeAsync(position.coords);
      const first=addresses[0];
      const region=[first?.region,first?.city].filter((part,index,array)=>part&&array.indexOf(part)===index).join(' · ')||first?.country||'';
      if(!region)throw new Error('暂时无法识别所在地区，请手动填写。');
      change('region',region);setError('');
    }catch(e){
      const message=e instanceof Error&&[
        '未获得定位权限，你仍可手动填写地区。',
        '设备定位服务未开启，你仍可手动填写地区。',
        LOCATION_UNAVAILABLE,
        '暂时无法识别所在地区，请手动填写。',
      ].includes(e.message)?e.message:LOCATION_UNAVAILABLE;
      setError(message);
    }
    finally{setLocating(false);}
  }

  async function save(){
    if(!store.cloudAuth){setError('请先登录邮箱账号。');return;}
    if(!form.displayName.trim()){setError('请填写昵称。');return;}
    setBusy(true);setError('');
    try{
      await store.cloudAuth.updateProfile({...form,displayName:form.displayName.trim(),region:form.region.trim(),school:form.school.trim(),bio:form.bio.trim()});
      await store.refreshAccountProfile();
      router.back();
    }catch(e){setError(e instanceof Error?e.message:'保存失败，请稍后重试。');}
    finally{setBusy(false);}
  }
  const ageText=form.age===null?'':String(form.age);
  return <Page>
    <PageTitle title="编辑个人资料" subtitle="这些资料保存在你的账号中，可在其他设备登录后查看。" />
    <View style={{backgroundColor:colors.white,borderRadius:19,padding:20,alignItems:'center',marginBottom:22}}>
      <Pressable onPress={()=>{void chooseAvatar();}} disabled={busy} accessibilityRole="button" accessibilityLabel="上传头像" style={{position:'relative'}}>
        <AvatarImage uri={form.avatarDataUri} size={86}/>
        <View style={{position:'absolute',right:-3,bottom:-3,width:28,height:28,borderRadius:14,backgroundColor:colors.gold,alignItems:'center',justifyContent:'center',borderWidth:2,borderColor:colors.white}}><Ionicons name="camera" color={colors.ink} size={15}/></View>
      </Pressable>
      <Text style={{fontSize:13,fontWeight:'700',color:colors.ink,marginTop:12}}>{busy?'正在保存头像…':'更换头像'}</Text>
      <Text style={{fontSize:11,color:colors.muted,marginTop:4}}>选择照片后自动裁成正方形并保存到账号</Text>
    </View>
    <Field label="昵称" value={form.displayName} onChangeText={v=>change('displayName',v)} placeholder="给自己起个名字" maxLength={40}/>
    <Field label="地区" value={form.region} onChangeText={v=>change('region',v)} placeholder="例如：香港" maxLength={80}/>
    <Pressable onPress={()=>{void fillCurrentRegion();}} disabled={locating} accessibilityRole="button" style={{alignSelf:'flex-start',flexDirection:'row',alignItems:'center',gap:7,marginTop:-8,marginBottom:22,paddingVertical:7}}><Ionicons name="location-outline" size={17} color={colors.success}/><Text style={{color:colors.success,fontSize:13,fontWeight:'700'}}>{locating?'正在获取地区…':'使用当前位置填写地区'}</Text></Pressable>
    <Field label="年龄（选填）" value={ageText} onChangeText={v=>change('age',v?Number(v.replace(/[^0-9]/g,'')):null)} placeholder="1–120" maxLength={3} keyboardType="number-pad"/>
    <Field label="学校（选填）" value={form.school} onChangeText={v=>change('school',v)} placeholder="例如：你的大学或学院" maxLength={100}/>
    <Field label="个人简介（选填）" value={form.bio} onChangeText={v=>change('bio',v)} placeholder="简单介绍自己和喜欢的摄影风格" maxLength={280} multiline/>
    <Text style={{fontSize:11,lineHeight:18,color:colors.muted,marginBottom:18}}>定位仅在点击时使用一次，只保存识别出的地区文字，不保存精确坐标。</Text>
    {error?<Text accessibilityRole="alert" style={{color:colors.danger,fontSize:12,lineHeight:18,marginBottom:14}}>{error}</Text>:null}
    <PrimaryButton title={busy?'正在保存…':'保存个人资料'} onPress={()=>{void save();}} disabled={busy||locating} icon="arrow-forward"/>
  </Page>;
}
